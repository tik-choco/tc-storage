import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { createNoteDocInboxActions, saveImportedNoteState } from '../src/app/appNoteDocInbox.js'
import { sha256Hex } from '../src/crypto/crypto.js'
import { createInitialSnapshot, fileContentIdentity, makeFileFromDataUrl, makeFolder, stripFileContent, type StorageSnapshot } from '../src/storage/domain.js'
import { loadSettings } from '../src/storage/localSettings.js'

const now = '2026-12-24T00:00:00.000Z'
const body = new TextEncoder().encode('# dummy note')
let store: Record<string, string>

beforeEach(() => {
  store = {}
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => store[key] ?? null, setItem: (key: string, value: string) => { store[key] = value },
  } })
})

async function fixture(options: { lastCid?: string; checksum?: string; fetched?: Uint8Array; noteCid?: string } = {}) {
  const inbox = makeFolder({ id: 'folder-inbox', name: 'tc-noteのノート', parentId: null, color: 'teal', roomId: 'room', now, nodeId: 'node-a' })
  const moved = { ...inbox, id: 'folder-moved', name: 'Moved' }
  const file = { ...stripFileContent(makeFileFromDataUrl({ id: 'file-a', folderId: moved.id, name: 'dummy.md', mimeType: 'text/markdown',
    size: body.length, dataUrl: 'data:,', checksum: options.checksum ?? await sha256Hex(body), now, nodeId: 'node-a' })), lastCid: options.lastCid }
  const snapshotRef = { current: { ...createInitialSnapshot('node-a'), folders: [inbox, moved], files: [file] } as StorageSnapshot }
  const saved: { cidFor: string; passphrase: string }[] = []
  const cache: { current: Record<string, string> } = { current: {} }
  const actions = createNoteDocInboxActions({
    snapshotRef,
    setSnapshot: (next) => { snapshotRef.current = typeof next === 'function' ? next(snapshotRef.current) : next },
    settingsRef: { current: { ...loadSettings(), nodeId: 'node-a' } },
    folderKeysRef: { current: { 'folder-inbox': 'dummy-inbox-key', 'folder-moved': 'dummy-moved-key' } },
    setFolderKeys: () => {},
    setFileContentCache: (next) => { cache.current = typeof next === 'function' ? next(cache.current) : next },
    fetchNote: async () => options.fetched,
    saveEncryptedFile: async ({ file: item, passphrase }) => { saved.push({ cidFor: item.id, passphrase }); return 'cid-restored' },
  })
  saveImportedNoteState(new Map([['note-a', { cid: 'cid-note', fileId: file.id }]]))
  const record = { cid: '', updatedAt: now, from: 'tc-note' as const, meta: { notes: [{ id: 'note-a', title: 'dummy', cid: options.noteCid ?? 'cid-note', updatedAt: 1 }] } }
  return { actions, record, saved, cache, snapshotRef }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

test('an unchanged note whose first store never finished gets its body back', async () => {
  const f = await fixture({ fetched: body })
  f.actions.importFromIndex(f.record)
  // Not a fixed delay: hashing takes longer when other test files keep the machine busy.
  for (let attempt = 0; attempt < 100 && !f.snapshotRef.current.files[0].lastCid; attempt += 1) await settle()
  assert.deepEqual(f.saved, [{ cidFor: 'file-a', passphrase: 'dummy-moved-key' }])
  assert.equal(f.snapshotRef.current.files[0].lastCid, 'cid-restored')
  assert.equal(f.snapshotRef.current.files[0].version, 1)
  assert.ok(f.cache.current[fileContentIdentity(f.snapshotRef.current.files[0])])
})

test('an unchanged note with a stored body is left alone by the normal import', async () => {
  const f = await fixture({ lastCid: 'cid-lost', fetched: body })
  f.actions.importFromIndex(f.record)
  await settle()
  assert.equal(f.saved.length, 0)
})

test('a retry restores a lost block from the original note', async () => {
  const f = await fixture({ lastCid: 'cid-lost', fetched: body })
  assert.equal(await f.actions.restoreFromIndex(f.record, 'file-a'), true)
  assert.equal(f.snapshotRef.current.files[0].lastCid, 'cid-restored')
})

test('a retry changes nothing when the note is unreachable, edited here, or belongs to another file', async () => {
  for (const options of [{ fetched: undefined }, { fetched: body, checksum: '0'.repeat(64) }, { fetched: body, noteCid: 'cid-newer' }]) {
    const f = await fixture({ lastCid: 'cid-lost', ...options })
    assert.equal(await f.actions.restoreFromIndex(f.record, 'file-a'), false)
    assert.equal(f.saved.length, 0)
    assert.equal(f.snapshotRef.current.files[0].lastCid, 'cid-lost')
  }
})

test('an edited note is encrypted with the key of the folder the file was moved to', async () => {
  const f = await fixture({ lastCid: 'cid-old', fetched: body, noteCid: 'cid-newer' })
  f.actions.importFromIndex(f.record)
  await settle()
  assert.deepEqual(f.saved, [{ cidFor: 'file-a', passphrase: 'dummy-moved-key' }])
  assert.equal(f.snapshotRef.current.files[0].version, 2)
})
