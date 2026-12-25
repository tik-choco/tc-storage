import type { Notice } from './appTypes.js'
import type { MutableRef, SetState } from './appControllerTypes.js'
import { nearestSharedAncestorFolder } from './appUtils.js'
import { addActivity, fileContentIdentity, touchSnapshot, type FileRecord, type FolderRecord, type StorageSnapshot } from '../storage/domain.js'
import { purgeFromTrash, restoreFromTrash, trashContents, type TrashItem } from '../storage/trash.js'
import { forgetRestoredFile, restoredFileCid } from '../vault/localContent.js'
import { trashText } from '../components/trashText.js'

interface TrashActionOptions {
  announceFolderChange: (folder: FolderRecord, changeType: 'file-upserted' | 'file-deleted' | 'folder-upserted', file?: FileRecord, changedFolder?: FolderRecord) => void
  folderKeysRef: MutableRef<Record<string, string>>
  nodeId: string
  scheduleFolderSync: (folderId: string, reason: string) => void
  setFileContentCache: SetState<Record<string, string>>
  setNotice: SetState<Notice>
  setSnapshot: SetState<StorageSnapshot>
  snapshotRef: MutableRef<StorageSnapshot>
  unpinContent: (cid: string) => Promise<unknown>
}

export function createTrashActions(options: TrashActionOptions) {
  const { announceFolderChange, folderKeysRef, nodeId, scheduleFolderSync, setFileContentCache, setNotice, setSnapshot, snapshotRef, unpinContent } = options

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
    const before = snapshotRef.current
    const removed = items.flatMap((item) => trashContents(before, item).files)
    const change = purgeFromTrash(before, items, now, nodeId)
    setSnapshot(touchSnapshot(change.snapshot, nodeId))
    for (const file of change.files) publish(file.folderId, (root) => announceFolderChange(root, 'file-deleted', file))
    releaseLocalContent(removed, change.snapshot)
  }

  function publish(folderId: string | null, announce: (root: FolderRecord) => void): void {
    const root = nearestSharedAncestorFolder(snapshotRef.current, folderId)
    if (!root || !folderKeysRef.current[root.id]) return
    announce(root)
    scheduleFolderSync(root.id, 'trash change')
  }

  // Another record can still use the same stored copy.
  function releaseLocalContent(removed: FileRecord[], after: StorageSnapshot): void {
    const cids = new Set<string>()
    for (const file of removed) {
      if (file.lastCid) cids.add(file.lastCid)
      if (file.lastShareCid) cids.add(file.lastShareCid)
      const passphrase = folderKeysRef.current[file.folderId]
      const restored = restoredFileCid(file, passphrase)
      if (!restored || after.files.some((other) => other.folderId === file.folderId && other.checksum === file.checksum)) continue
      forgetRestoredFile(file, passphrase)
      cids.add(restored)
    }
    for (const file of after.files) {
      if (file.lastCid) cids.delete(file.lastCid)
      if (file.lastShareCid) cids.delete(file.lastShareCid)
    }
    setFileContentCache((current) => {
      const next = { ...current }
      for (const file of removed) { delete next[file.id]; delete next[fileContentIdentity(file)] }
      return next
    })
    // A copy that was never pinned here has nothing to release.
    for (const cid of cids) void unpinContent(cid).catch(() => {})
  }

  return { purgeTrashItems, restoreTrashItem }
}
