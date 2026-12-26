import type { Notice } from './appTypes.js'
import type { MutableRef, SetState } from './appControllerTypes.js'
import { nearestSharedAncestorFolder } from './appUtils.js'
import { addActivity, fileContentIdentity, touchSnapshot, type FileRecord, type FolderRecord, type StorageSnapshot } from '../storage/domain.js'
import { isPurgedFile, purgeFromTrash, restoreFromTrash, type TrashItem } from '../storage/trash.js'
import { fileBeforeVaultMove, forgetRestoredFile, restoredFileCid } from '../vault/localContent.js'
import { trashText } from '../components/trashText.js'

interface TrashActionOptions {
  announceFolderChange: (folder: FolderRecord, changeType: 'file-upserted' | 'file-deleted' | 'folder-upserted', file?: FileRecord, changedFolder?: FolderRecord) => void
  folderKeysRef: MutableRef<Record<string, string>>
  nodeId: string
  scheduleFolderSync: (folderId: string, reason: string) => void
  setNotice: SetState<Notice>
  setSnapshot: SetState<StorageSnapshot>
  snapshotRef: MutableRef<StorageSnapshot>
}

export function createTrashActions(options: TrashActionOptions) {
  const { announceFolderChange, folderKeysRef, nodeId, scheduleFolderSync, setNotice, setSnapshot, snapshotRef } = options

  function restoreTrashItem(item: TrashItem): void {
    const now = new Date().toISOString()
    const change = restoreFromTrash(snapshotRef.current, item, now, nodeId, trashText().restoredFolder)
    if (!change) return setNotice({ tone: 'error', text: trashText().cannotRestore })
    const { folders, files } = change
    setSnapshot(touchSnapshot(addActivity(change.snapshot, {
      actorNodeId: nodeId, action: `${item.type}.restore`, detail: item.name, [`${item.type}Id`]: item.id,
    }, now), nodeId))
    for (const folder of folders) publish(folder.parentId, (root) => announceFolderChange(root, 'folder-upserted', undefined, folder))
    for (const file of files) publish(file.folderId, (root) => announceFolderChange(root, 'file-upserted', file))
    setNotice({ tone: 'success', text: trashText().restored(item.name) })
  }

  function purgeTrashItems(items: TrashItem[]): void {
    const now = new Date().toISOString()
    const change = purgeFromTrash(snapshotRef.current, items, now, nodeId)
    setSnapshot(touchSnapshot(change.snapshot, nodeId))
    for (const file of change.files) publish(file.folderId, (root) => announceFolderChange(root, 'file-deleted', file))
  }

  function publish(folderId: string | null, announce: (root: FolderRecord) => void): void {
    const root = nearestSharedAncestorFolder(snapshotRef.current, folderId)
    if (!root || !folderKeysRef.current[root.id]) return
    announce(root)
    scheduleFolderSync(root.id, 'trash change')
  }

  return { purgeTrashItems, restoreTrashItem }
}

function* contentLocations(files: FileRecord[]) {
  for (const file of files) {
    if (isPurgedFile(file)) continue
    yield file
    const source = fileBeforeVaultMove(file)
    if (source) yield source
  }
}

function contentKey(file: FileRecord) {
  return JSON.stringify([file.folderId, file.checksum])
}

// Both sync and local edits update snapshotRef synchronously. Only release bytes when
// the merged record actually became a purge, never for a missing row or a soft delete.
export function withPurgeCleanup(
  { snapshotRef, setSnapshot, folderKeysRef }: Pick<TrashActionOptions, 'snapshotRef' | 'setSnapshot' | 'folderKeysRef'>,
  fileContentCacheRef: MutableRef<Record<string, string>>,
  setFileContentCache: SetState<Record<string, string>>,
  unpinContent: (cid: string) => Promise<unknown>,
): SetState<StorageSnapshot> {
  return update => {
    const before = snapshotRef.current.files
    setSnapshot(update)
    const after = snapshotRef.current.files
    if (before === after) return
    const purged = new Set(after.filter(isPurgedFile).map(file => file.id))
    if (!purged.size) return
    const removed = before.filter(file => purged.has(file.id) && !isPurgedFile(file))
    if (!removed.length) return

    const used = new Set<string>()
    const retainedCids = new Set<string>()
    for (const file of contentLocations(after)) {
      used.add(contentKey(file))
      if (file.lastCid) retainedCids.add(file.lastCid)
      if (file.lastShareCid) retainedCids.add(file.lastShareCid)
    }
    const cids = new Set<string>()
    for (const file of contentLocations(removed)) {
      if (file.lastCid) cids.add(file.lastCid)
      if (file.lastShareCid) cids.add(file.lastShareCid)
      const passphrase = folderKeysRef.current[file.folderId]
      const restored = restoredFileCid(file, passphrase)
      if (!restored) continue
      if (used.has(contentKey(file))) {
        retainedCids.add(restored)
        continue
      }
      forgetRestoredFile(file, passphrase)
      cids.add(restored)
    }
    setFileContentCache(current => {
      const next = { ...current }
      for (const file of removed) { delete next[file.id]; delete next[fileContentIdentity(file)] }
      fileContentCacheRef.current = next
      return next
    })
    // A copy that was never pinned here has nothing to release.
    for (const cid of cids) if (!retainedCids.has(cid)) void unpinContent(cid).catch(() => {})
  }
}
