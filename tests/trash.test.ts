import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeSnapshots, stampFilePatch, stampFolderPatch } from '../src/storage/crdt.js'
import { activeFiles, activeFolders, compactSnapshotTombstones, makeFileFromDataUrl, makeFolder, type FileRecord, type StorageSnapshot } from '../src/storage/domain.js'
import { isInTrash, listTrash, purgeFromTrash, restoreFromTrash } from '../src/storage/trash.js'

const created = '2025-01-01T00:00:00.000Z', deletedAt = '2025-02-01T00:00:00.000Z', later = '2025-02-02T00:00:00.000Z'
const now = Date.parse(later), day = 86_400_000
const folder = (id: string, parentId: string | null) => makeFolder({ id, name: id, parentId, color: 'blue', roomId: 'room', now: created, nodeId: 'a' })
const file = (id: string, folderId: string) => makeFileFromDataUrl({ id, folderId, name: `${id}.txt`, mimeType: 'text/plain', size: 3,
  dataUrl: 'data:text/plain;base64,YWJj', checksum: 'c'.repeat(64), now: created, nodeId: 'a' })
const drop = (record: FileRecord, at = deletedAt) => stampFilePatch(record, { deletedAt: at }, at, 'a')

function workspace(): StorageSnapshot {
  const dropped = (id: string, parentId: string | null) => stampFolderPatch(folder(id, parentId), { deletedAt }, deletedAt, 'a')
  return { folders: [folder('kept', null), dropped('top', null), dropped('sub', 'top')],
    files: [drop(file('early', 'sub'), '2025-01-20T00:00:00.000Z'), drop(file('inside', 'sub')), drop(file('single', 'kept')), file('live', 'kept')],
    activity: [], clock: 1, originNode: 'a' }
}

test('shows one entry per deletion and hides it after 30 days', () => {
  const items = listTrash(workspace(), now)
  assert.deepEqual(items.map((item) => [item.type, item.id, item.fileCount, item.daysLeft]).sort(),
    [['file', 'early', 1, 17], ['file', 'single', 1, 29], ['folder', 'top', 1, 29]].sort())
  assert.deepEqual(listTrash(workspace(), Date.parse(deletedAt) + 30 * day), [])
})

test('restores a folder with what was deleted together, leaving earlier deletions', () => {
  const change = restoreFromTrash(workspace(), { type: 'folder', id: 'top' }, later, 'b', 'Restored')!
  assert.deepEqual(activeFolders(change.snapshot).map((item) => item.id).sort(), ['kept', 'sub', 'top'])
  assert.deepEqual(activeFiles(change.snapshot).map((item) => item.id).sort(), ['inside', 'live'])
  assert.deepEqual(listTrash(change.snapshot, now).map((item) => item.id).sort(), ['early', 'single'])
})

test('restores a file whose folders were deleted, without their other contents', () => {
  const change = restoreFromTrash(workspace(), { type: 'file', id: 'early' }, later, 'b', 'Restored')!
  assert.deepEqual(activeFolders(change.snapshot).map((item) => item.id).sort(), ['kept', 'sub', 'top'])
  assert.deepEqual(activeFiles(change.snapshot).map((item) => item.id).sort(), ['early', 'live'])
})

test('gives a restored item a free name and does not resume sharing', () => {
  const base = workspace()
  base.files.push({ ...file('new', 'kept'), name: 'SINGLE.txt' })
  base.folders = base.folders.map((item) => item.id === 'top' ? { ...item, shareEnabled: true } : item)
  assert.equal(restoreFromTrash(base, { type: 'file', id: 'single' }, later, 'b', 'Restored')!.files[0].name, 'single (2).txt')
  assert.equal(restoreFromTrash(base, { type: 'folder', id: 'top' }, later, 'b', 'Restored')!.folders.every((item) => !item.shareEnabled), true)
  assert.equal(restoreFromTrash(base, { type: 'file', id: 'live' }, later, 'b', 'Restored'), undefined)
})

test('a purge leaves only a tombstone that keeps old devices from restoring the file', () => {
  const before = workspace()
  const { snapshot } = purgeFromTrash(before, listTrash(before, now), later, 'a')
  assert.deepEqual(listTrash(snapshot, now), [])
  const purged = snapshot.files.find((item) => item.id === 'single')!
  assert.equal(purged.deletedAt, deletedAt)
  assert.equal(purged.size, 0)
  assert.doesNotMatch(JSON.stringify(snapshot.files.filter((item) => item.deletedAt)), /single\.txt|cccc|YWJj/)
  const stale = { ...before, files: before.files.map((item) => ({ ...file(item.id, item.folderId) })) }
  for (const merged of [mergeSnapshots(stale, snapshot), mergeSnapshots(snapshot, stale)]) {
    assert.deepEqual(activeFiles(merged).map((item) => item.id), ['live'])
  }
  assert.ok(compactSnapshotTombstones(snapshot, Date.parse(deletedAt) + 89 * day).files.some((item) => item.id === 'single'))
})

test('a concurrent restore and purge settle on one of them as a whole', () => {
  const base = workspace(), item = { type: 'file', id: 'single' } as const
  const earlier = '2025-02-01T12:00:00.000Z'
  const settle = (restoredAt: string, purgedAt: string) => {
    const restored = restoreFromTrash(base, item, restoredAt, 'a', 'Restored')!.snapshot
    const purged = purgeFromTrash(base, [item], purgedAt, 'b').snapshot
    const [left, right] = [mergeSnapshots(restored, purged), mergeSnapshots(purged, restored)].map((s) => s.files.find((f) => f.id === 'single')!)
    assert.deepEqual([left.deletedAt, left.size, left.name, left.checksum], [right.deletedAt, right.size, right.name, right.checksum])
    return left
  }
  assert.deepEqual([settle(later, earlier).deletedAt, settle(later, earlier).size, settle(later, earlier).name], [undefined, 3, 'single.txt'])
  const purged = settle(earlier, later)
  assert.equal(purged.size, 0)
  assert.equal(isInTrash(purged, now), false)
})
