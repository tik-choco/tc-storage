import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTrashActions, withPurgeCleanup } from '../src/app/appTrashActions.js'
import type { SetState } from '../src/app/appControllerTypes.js'
import type { Notice } from '../src/app/appTypes.js'
import { stampFilePatch } from '../src/storage/crdt.js'
import { fileContentIdentity, makeFileFromDataUrl, makeFolder, type StorageSnapshot } from '../src/storage/domain.js'
import { applyWorkspace } from '../src/vault/adapter.js'
import { projectWorkspace } from '../src/vault/state.js'
import { rememberRestoredFile, restoredFileCid } from '../src/vault/localContent.js'
import { listTrash, purgeFromTrash } from '../src/storage/trash.js'

const created = '2025-01-01T00:00:00.000Z'

function setup() {
  const deletedAt = new Date().toISOString()
  const folder = { ...makeFolder({ id: 'dir', name: 'Shared', parentId: null, color: 'blue', roomId: 'room', now: created, nodeId: 'a' }), shareEnabled: true }
  const file = (id: string, lastCid: string) => stampFilePatch(makeFileFromDataUrl({ id, folderId: 'dir', name: id, mimeType: 'text/plain', size: 3,
    dataUrl: 'data:text/plain;base64,YWJj', checksum: 'c'.repeat(64), now: created, nodeId: 'a' }), { lastCid, deletedAt }, deletedAt, 'a')
  const snapshotRef = { current: { folders: [folder], files: [file('one', 'cid-one'), file('two', 'cid-two'), file('copy', 'cid-two')],
    activity: [], clock: 1, originNode: 'a' } as StorageSnapshot }
  const cache = { current: { one: 'x', two: 'y' } as Record<string, string> }
  const announced: string[] = [], synced: string[] = [], unpinned: string[] = [], notices: Notice[] = []
  const setter = <T,>(ref: { current: T }): SetState<T> => (update) => { ref.current = typeof update === 'function' ? (update as (value: T) => T)(ref.current) : update }
  const folderKeysRef = { current: { dir: 'dummy-key' } }
  const setSnapshot = withPurgeCleanup({ snapshotRef, setSnapshot: setter(snapshotRef), folderKeysRef },
    cache, setter(cache), async cid => { unpinned.push(cid) })
  const actions = createTrashActions({
    announceFolderChange: (root, type, record) => { announced.push(`${root.id}:${type}:${record?.id}`) },
    folderKeysRef, nodeId: 'a', scheduleFolderSync: (id) => { synced.push(id) },
    setNotice: (notice) => { notices.push(notice as Notice) }, setSnapshot, snapshotRef,
  })
  const item = (id: string) => listTrash(snapshotRef.current).find((entry) => entry.id === id)!
  return { setSnapshot, actions, announced, cache, item, notices, snapshotRef, synced, unpinned }
}

test('restoring a file in a shared folder tells its members', () => {
  const app = setup()
  const one = app.item('one')
  app.actions.restoreTrashItem(one)
  assert.equal(app.snapshotRef.current.files[0].deletedAt, undefined)
  assert.equal(app.snapshotRef.current.files[0].lastCid, 'cid-one')
  assert.deepEqual([app.announced, app.synced], [['dir:file-upserted:one'], ['dir']])
  app.actions.restoreTrashItem(one)
  assert.equal(app.notices.at(-1)?.tone, 'error')
})

test('deleting forever releases only copies no other record uses', () => {
  const app = setup()
  app.actions.purgeTrashItems([app.item('one'), app.item('two')])
  assert.deepEqual(app.unpinned, ['cid-one'])
  assert.deepEqual(app.cache.current, {})
  assert.deepEqual(listTrash(app.snapshotRef.current).map((entry) => entry.id), ['copy'])
  assert.deepEqual(app.announced, ['dir:file-deleted:one', 'dir:file-deleted:two'])
})

test('vault sync keeps restorable bytes and releases the last local copy once', t => {
  const disk = new Map<string, string>()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => disk.get(key) ?? null,
    setItem: (key: string, value: string) => disk.set(key, value),
    removeItem: (key: string) => disk.delete(key),
  } })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  const { setSnapshot, snapshotRef, cache, unpinned } = setup()
  const remote = snapshotRef.current
  const file = remote.files[0]
  rememberRestoredFile(file, 'dummy-key', 'dummy-prefetch')
  cache.current[fileContentIdentity(file)] = 'dummy-bytes'
  snapshotRef.current = { ...remote, files: remote.files.map(row => makeFileFromDataUrl({
    id: row.id, folderId: row.folderId, name: row.name, mimeType: row.mimeType, size: row.size,
    checksum: row.checksum, dataUrl: '', now: created, nodeId: 'b',
  })) }
  const receive = (snapshot: StorageSnapshot) => setSnapshot(local => applyWorkspace(local, projectWorkspace(snapshot, {})))
  receive(remote)
  assert.equal(listTrash(snapshotRef.current).length, 3)
  assert.equal(restoredFileCid(file, 'dummy-key'), 'dummy-prefetch')
  assert.deepEqual(unpinned, [])

  const at = new Date(Date.now() + 1000).toISOString()
  const first = purgeFromTrash(remote, [{ type: 'file', id: 'one' }], at, 'a').snapshot
  receive(first)
  assert.equal(restoredFileCid(file, 'dummy-key'), 'dummy-prefetch')
  assert.deepEqual(cache.current, { two: 'y' })
  assert.deepEqual(unpinned, [])

  const last = purgeFromTrash(first, listTrash(first), at, 'a').snapshot
  receive(last)
  receive(last)
  assert.equal(restoredFileCid(file, 'dummy-key'), null)
  assert.deepEqual(cache.current, {})
  assert.deepEqual(unpinned, ['dummy-prefetch'])
})

test('a device that missed the trash update releases its own CIDs when the purge arrives', () => {
  const { setSnapshot, snapshotRef, unpinned } = setup()
  const remote = snapshotRef.current
  const file = makeFileFromDataUrl({ id: 'one', folderId: 'dir', name: 'one', mimeType: 'text/plain',
    size: 3, checksum: 'c'.repeat(64), dataUrl: '', now: created, nodeId: 'b' })
  snapshotRef.current = { ...remote, files: [{ ...file, lastCid: 'dummy-local', lastShareCid: 'dummy-share' }] }
  const at = new Date(Date.now() + 1000).toISOString()
  const purged = purgeFromTrash(remote, listTrash(remote), at, 'a').snapshot
  setSnapshot(applyWorkspace(snapshotRef.current, projectWorkspace(purged, {})))
  assert.deepEqual(unpinned, ['dummy-local', 'dummy-share'])
})
