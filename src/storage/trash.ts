import { stampFilePatch, stampFolderPatch } from './crdt.js'
import type { FileRecord, FolderRecord, StorageSnapshot } from './domain.js'

export const trashRetentionDays = 30
const dayMs = 24 * 60 * 60 * 1000

// "Delete forever" keeps the tombstone, so a device that was away cannot bring the item back.
// It empties the record with fields every released version already accepts. DEL cannot be
// typed into a name, so this value never collides with a real one.
const purgedName = '\u007fpurged'
const emptyChecksum = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

type Row = Pick<FileRecord | FolderRecord, 'name' | 'deletedAt'>
type Contents = { folders: FolderRecord[]; files: FileRecord[] }

export type TrashItem = {
  type: 'file' | 'folder'
  id: string
  name: string
  deletedAt: string
  daysLeft: number
  fileCount: number
  size: number
}

export function isPurgedFile(file: FileRecord): boolean {
  return Boolean(file.deletedAt && file.name === purgedName && file.size === 0 && file.checksum === emptyChecksum)
}

export function isInTrash(row: Row, now = Date.now()): boolean {
  if (!row.deletedAt || row.name === purgedName) return false
  return now - Date.parse(row.deletedAt) < trashRetentionDays * dayMs
}

/** One entry per deletion: items removed together with their folder are shown as that folder. */
export function listTrash(snapshot: StorageSnapshot, now = Date.now()): TrashItem[] {
  const folders = new Map(snapshot.folders.map((folder) => [folder.id, folder]))
  const coveredBy = (parentId: string | null, deletedAt: string | undefined) => {
    const parent = parentId ? folders.get(parentId) : undefined
    return Boolean(parent && parent.deletedAt === deletedAt && isInTrash(parent, now))
  }
  const base = (row: FileRecord | FolderRecord) => ({
    id: row.id, name: row.name, deletedAt: row.deletedAt!,
    daysLeft: Math.max(1, Math.min(trashRetentionDays, Math.ceil(trashRetentionDays - (now - Date.parse(row.deletedAt!)) / dayMs))),
  })
  const folderItems = snapshot.folders
    .filter((folder) => isInTrash(folder, now) && !coveredBy(folder.parentId, folder.deletedAt))
    .map((folder): TrashItem => {
      const files = deletedTogether(snapshot, folder).files
      return { ...base(folder), type: 'folder', fileCount: files.length, size: files.reduce((sum, file) => sum + file.size, 0) }
    })
  const fileItems = snapshot.files
    .filter((file) => isInTrash(file, now) && !coveredBy(file.folderId, file.deletedAt))
    .map((file): TrashItem => ({ ...base(file), type: 'file', fileCount: 1, size: file.size }))
  return [...folderItems, ...fileItems].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.id.localeCompare(b.id))
}

/** The records one trash entry stands for. Items deleted earlier keep their own entry. */
export function trashContents(snapshot: StorageSnapshot, item: Pick<TrashItem, 'type' | 'id'>): Contents {
  if (item.type === 'file') return { folders: [], files: snapshot.files.filter((file) => file.id === item.id && file.deletedAt) }
  const folder = snapshot.folders.find((row) => row.id === item.id && row.deletedAt)
  return folder ? deletedTogether(snapshot, folder) : { folders: [], files: [] }
}

function deletedTogether(snapshot: StorageSnapshot, root: FolderRecord): Contents {
  const ids = new Set([root.id])
  for (let size = 0; size !== ids.size;) {
    size = ids.size
    for (const folder of snapshot.folders) {
      if (folder.parentId && ids.has(folder.parentId) && folder.deletedAt === root.deletedAt) ids.add(folder.id)
    }
  }
  return {
    folders: snapshot.folders.filter((folder) => ids.has(folder.id)),
    files: snapshot.files.filter((file) => ids.has(file.folderId) && file.deletedAt === root.deletedAt && file.name !== purgedName),
  }
}

export type TrashChange = { snapshot: StorageSnapshot; folders: FolderRecord[]; files: FileRecord[] }

/** Returns undefined when the item left the trash or has no folder to return to. */
export function restoreFromTrash(
  snapshot: StorageSnapshot, item: Pick<TrashItem, 'type' | 'id'>, at: string, nodeId: string, fallbackFolderName: string,
): TrashChange | undefined {
  const contents = trashContents(snapshot, item)
  const root = item.type === 'folder' ? contents.folders.find((folder) => folder.id === item.id) : contents.files[0]
  if (!root || root.name === purgedName) return undefined
  const folders = new Map(contents.folders.map((folder) => [folder.id, folder]))
  // A deleted parent returns too, without its other contents.
  let parentId = 'folderId' in root ? root.folderId : root.parentId
  while (parentId && !folders.has(parentId)) {
    const parent = snapshot.folders.find((folder) => folder.id === parentId)
    if (!parent) {
      if ('folderId' in root && folders.size === 0) return undefined
      break
    }
    if (!parent.deletedAt) break
    folders.set(parent.id, parent)
    parentId = parent.parentId
  }
  // Restamp everything a concurrent "delete forever" would change, so one of the two wins as a whole.
  const restoredFolders = [...folders.values()].map((folder) => stampFolderPatch(folder, {
    name: folder.name === purgedName ? fallbackFolderName : freeName(snapshot.folders, folder, (row) => row.parentId === folder.parentId),
    // Sharing is never resumed silently; the owner can share the folder again.
    ...(folder.shareEnabled && { shareEnabled: false }),
    deletedAt: undefined,
  }, at, nodeId))
  const restoredFiles = contents.files.map((file) => stampFilePatch(file, {
    name: freeName(snapshot.files, file, (row) => row.folderId === file.folderId),
    folderId: file.folderId, mimeType: file.mimeType, size: file.size, checksum: file.checksum, version: file.version,
    deletedAt: undefined,
  }, at, nodeId))
  return replaceRows(snapshot, restoredFolders, restoredFiles)
}

export function purgeFromTrash(snapshot: StorageSnapshot, items: Pick<TrashItem, 'type' | 'id'>[], at: string, nodeId: string): TrashChange {
  const contents = items.map((item) => trashContents(snapshot, item))
  const folders = new Map(contents.flatMap((c) => c.folders).map((folder) => [folder.id, folder]))
  const files = new Map(contents.flatMap((c) => c.files).map((file) => [file.id, file]))
  return replaceRows(snapshot,
    [...folders.values()].map((folder) => stampFolderPatch(folder, { name: purgedName, deletedAt: folder.deletedAt }, at, nodeId)),
    [...files.values()].map((file) => {
      const { dataUrl: _dataUrl, ...record } = file
      return stampFilePatch(record, {
        name: purgedName, folderId: file.folderId, mimeType: 'application/octet-stream', size: 0, checksum: emptyChecksum,
        version: file.version + 1, lastCid: undefined, lastShareCid: undefined, deletedAt: file.deletedAt,
      }, at, nodeId)
    }))
}

function replaceRows(snapshot: StorageSnapshot, folders: FolderRecord[], files: FileRecord[]): TrashChange {
  const folderById = new Map(folders.map((folder) => [folder.id, folder]))
  const fileById = new Map(files.map((file) => [file.id, file]))
  return { folders, files, snapshot: { ...snapshot,
    folders: snapshot.folders.map((folder) => folderById.get(folder.id) ?? folder),
    files: snapshot.files.map((file) => fileById.get(file.id) ?? file) } }
}

function freeName<T extends Row & { id: string }>(rows: T[], row: T, sibling: (row: T) => boolean): string {
  const used = new Set(rows.filter((other) => other.id !== row.id && !other.deletedAt && sibling(other)).map((other) => other.name.toLowerCase()))
  if (!used.has(row.name.toLowerCase())) return row.name
  const dot = 'folderId' in row ? row.name.lastIndexOf('.') : -1
  const [stem, extension] = dot > 0 ? [row.name.slice(0, dot), row.name.slice(dot)] : [row.name, '']
  for (let n = 2; ; n += 1) {
    const name = `${stem} (${n})${extension}`
    if (!used.has(name.toLowerCase())) return name
  }
}
