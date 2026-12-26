import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createVault, generateVaultCode, loadAppState, saveSettings, sha256, type EscrowTransport } from '@tik-choco/mistvault'
import { fileContentFailureMessage, makeFileLoadFailure } from '../app/fileContentFailure.js'
import { createFileContentActions } from '../app/appFileContentActions.js'
import type { SetState } from '../app/appControllerTypes.js'
import { createWorkspaceVaultHost, useWorkspaceSetters } from '../app/useWorkspaceVault.js'
import { EscrowTestServer } from '../escrow/storageTestTransport.js'
import { stampFilePatch } from '../storage/crdt.js'
import { makeFileFromDataUrl, makeFolder, stripSnapshotFileContent, type StorageSnapshot } from '../storage/domain.js'
import { bytesToDataUrl } from '../storage/fileIO.js'
import { purgeFromTrash } from '../storage/trash.js'
import { RemoteContentError, StorageFullError } from '../util/errors.js'
import { createVaultAdapter } from './adapter.js'
import { registerVaultHost } from './host.js'
import { vaultText } from './i18n.js'
import { restoredFileCid } from './localContent.js'
import { setOfflineItem } from './offline.js'
import { fetchVaultFile, omittedFiles, onDemandParts, pendingSaves, subscribePendingSaves, vaultDestination } from './onDemand.js'
import { parts } from './parts.js'
import { filePlacement } from './placement.js'

const mist = vi.hoisted(() => ({ storage_is_pinned: vi.fn(), save: vi.fn() }))
vi.mock('../storage/mistStorage.js', async original => ({ ...await original<object>(),
  loadMistModule: async () => mist, saveEncryptedFileToMist: mist.save }))
vi.mock('preact/hooks', async original => ({ ...await original<object>(), useCallback: (f: unknown) => f }))

const at = '2025-01-01T00:00:00.000Z', limit = 32 * 1024 * 1024
const folder = makeFolder({ id: 'dir', name: 'Folder', parentId: null, roomId: 'app', nodeId: 'a', color: 'blue', now: at })
async function makeFile(id: string, body: string) {
  const bytes = new TextEncoder().encode(body)
  return makeFileFromDataUrl({ id, folderId: 'dir', name: id, now: at, nodeId: 'a', checksum: await sha256(bytes),
    mimeType: 'text/plain', size: bytes.length, dataUrl: bytesToDataUrl(bytes, 'text/plain') })
}
const one = await makeFile('one', 'first'), two = await makeFile('two', 'second')
const full: StorageSnapshot = { folders: [folder], files: [one, two], activity: [], clock: 1, originNode: 'a' }
const empty: StorageSnapshot = { ...full, folders: [], files: [] }

function newStorage(): Storage {
  const data = new Map<string, string>()
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) }, removeItem: k => { data.delete(k) },
    key: n => [...data.keys()][n] ?? null, clear: () => data.clear(), get length() { return data.size } }
}
function cell<T>(initial: T) {
  const ref = { current: initial }
  const set: SetState<T> = update => { ref.current = typeof update === 'function' ? (update as (current: T) => T)(ref.current) : update }
  return { ref, set }
}

/** Counts room users like createVaultTransport, which the session and an opened file share. */
function counted(source: EscrowTransport): EscrowTransport {
  let users = 0
  return { join: room => { users++; return source.join(room) }, leave: room => { if (users && !--users) source.leave(room) },
    send: (room, to, bytes) => source.send(room, to, bytes), onMessage: (room, cb) => source.onMessage(room, cb),
    onPeer: (room, cb) => source.onPeer(room, cb), storageAdd: (name, bytes) => source.storageAdd(name, bytes), storageGet: cid => source.storageGet(cid) }
}

let provider: EscrowTestServer, code: string
const cleanup: (() => void)[] = []
beforeEach(() => {
  vi.resetAllMocks()
  mist.save.mockResolvedValue('local-copy')
  provider = new EscrowTestServer()
  code = generateVaultCode()
})
afterEach(() => { for (const off of cleanup.splice(0).reverse()) off(); vi.unstubAllGlobals() })

/** One browser: its own localStorage, workspace, reader and vault session. */
function device(snapshot: StorageSnapshot, keys: Record<string, string>) {
  for (const off of cleanup.splice(0).reverse()) off()
  vi.stubGlobal('localStorage', newStorage())
  saveSettings({ v: 1, mode: 'auto', room: '', rev: 0, code }, localStorage)
  const workspace = cell(snapshot), folderKeys = cell(keys), cache = cell<Record<string, string>>({})
  const setters = useWorkspaceSetters(workspace.ref, workspace.set, folderKeys.ref, folderKeys.set)
  const transport = counted(provider.transport())
  const noop = vi.fn()
  const reader = createFileContentActions({ snapshotRef: workspace.ref, folderKeysRef: folderKeys.ref, fileShareKeysRef: { current: {} },
    settingsRef: { current: { nodeId: 'a', roomId: 'home', identity: null, autoConnect: false, profileName: '', avatarFileId: '', avatarUrl: '' } },
    fileContentCacheRef: cache.ref, setFileContentCache: cache.set, fileContentLoadsRef: { current: {} },
    loadEncryptedFile: vi.fn().mockRejectedValue(new Error('storage_get failed')),
    hasVaultContent: () => Boolean(vaultDestination()),
    loadVaultContent: async file => bytesToDataUrl(await fetchVaultFile(transport, file, { provider: 50, fetch: 1000 }), file.mimeType),
    setNotice: noop, setSnapshot: setters.setSnapshot, startDownloadProgress: () => 0, startFileLoadProgress: () => '',
    finishDownloadProgress: noop, finishFileLoadProgress: noop, updateDownloadProgress: noop, failDownloadProgress: noop, failFileLoadProgress: noop })
  cleanup.push(registerVaultHost(createWorkspaceVaultHost({ current: { ...setters, snapshotRef: workspace.ref, folderKeysRef: folderKeys.ref,
    fileContentCacheRef: cache.ref, setFileContentCache: cache.set, roomIds: ['app'], nodeId: 'a',
    hasPinnedFileContent: reader.hasPinnedFileContent, ensureFileContent: reader.ensureFileContent } })))
  const vault = createVault({ adapter: createVaultAdapter(onDemandParts(parts)), storage: localStorage, transport: () => transport })
  cleanup.push(() => vault.dispose())
  const file = (id: string) => workspace.ref.current.files.find(f => f.id === id)!
  return { ...setters, workspace, cache, reader, vault, file, transport }
}
async function storedByFirstDevice(snapshot = full) {
  const first = device(snapshot, { dir: 'key' })
  await first.vault.saveNow()
  expect(first.vault.getView().status).toBe('saved')
  return first
}
const partPuts = () => provider.putLog.filter(put => put.head.schema === 'tc-vault/part/1').length

it('lists every file on a new device without downloading contents, then opens the chosen one', async () => {
  await storedByFirstDevice()
  const uploads = partPuts()
  expect(uploads).toBe(2)
  const second = device(empty, {})
  await second.vault.restoreNow()
  expect(second.workspace.ref.current.files.map(f => f.id)).toEqual(['one', 'two'])
  expect(second.vault.getView().parts.pending).toBe(0)
  expect(mist.save).not.toHaveBeenCalled()
  expect(second.cache.ref.current).toEqual({})
  expect(second.reader.canResolveFileContent(second.file('one'))).toBe(false)
  expect(second.reader.canOpenFileContent(second.file('one'))).toBe(true)

  expect((await second.reader.ensureFileContent(second.file('one'))).dataUrl).toBe(one.dataUrl)
  expect(Object.values(second.cache.ref.current)).toEqual([one.dataUrl])

  // The next pass stores the opened file locally and uploads nothing back.
  await second.vault.restoreNow()
  expect(mist.save).toHaveBeenCalledOnce()
  second.setSnapshot(s => ({ ...s, files: s.files.map(f => f.id === 'two' ? stampFilePatch(f, { name: 'renamed' }, '2025-01-02T00:00:00.000Z', 'b') : f) }))
  await second.vault.saveNow()
  expect(second.vault.getView().status).toBe('saved')
  expect(partPuts()).toBe(uploads)
})

it('retries an opened file after freeing space without restarting or uploading it again', async () => {
  await storedByFirstDevice()
  const uploads = partPuts()
  const second = device(empty, {})
  await second.vault.restoreNow()
  const file = second.file('one')
  const placement = () => filePlacement(file, { active: true, omitted: new Set(), pending: pendingSaves(),
    local: second.reader.canResolveFileContent(file), shared: false })
  const changes = vi.fn(placement)
  cleanup.push(subscribePendingSaves(changes))
  await second.reader.ensureFileContent(file)
  expect(placement()).toBe('unsaved')

  mist.save.mockRejectedValueOnce(new DOMException('dummy', 'QuotaExceededError'))
  setOfflineItem(file.id, true)
  await second.vault.restoreNow()
  expect(second.vault.getView().parts.pending).toBe(1)
  expect(placement()).toBe('full')
  expect(restoredFileCid(file, 'key')).toBeNull()
  expect((await second.reader.ensureFileContent(file)).dataUrl).toBe(one.dataUrl)
  expect(await onDemandParts(parts).read('f:' + file.checksum)).toBeNull()

  setOfflineItem(file.id, false)
  setOfflineItem(file.id, true)
  await second.vault.restoreNow()
  expect(mist.save).toHaveBeenCalledTimes(2)
  expect(second.vault.getView().parts.pending).toBe(0)
  expect(placement()).toBeUndefined()
  expect(restoredFileCid(file, 'key')).toBe('local-copy')
  expect(changes.mock.results.map(result => result.value)).toEqual(['unsaved', 'full', undefined])
  await second.vault.restoreNow()
  expect(mist.save).toHaveBeenCalledTimes(2)
  expect(partPuts()).toBe(uploads)
})

it('retries a failed install on the next restore even without an offline selection', async () => {
  await storedByFirstDevice()
  const second = device(empty, {})
  await second.vault.restoreNow()
  const file = second.file('one')
  await second.reader.ensureFileContent(file)
  mist.save.mockRejectedValueOnce(new Error('dummy write error'))
  await second.vault.restoreNow()
  expect(pendingSaves().get('f:' + file.checksum)).toBe('unsaved')
  await second.vault.restoreNow()
  expect(restoredFileCid(file, 'key')).toBe('local-copy')
  expect(pendingSaves().size).toBe(0)
})

it('reports an OPFS quota error during download and allows reopening', async () => {
  await storedByFirstDevice()
  const second = device(empty, {})
  await second.vault.restoreNow()
  const get = vi.spyOn(second.transport, 'storageGet').mockRejectedValue('storage_get failed: QuotaExceededError')
  const file = second.file('one')
  const failure = await second.reader.ensureFileContent(file).catch((error: unknown) => error)
  expect(failure).toBeInstanceOf(StorageFullError)
  expect(fileContentFailureMessage(makeFileLoadFailure(failure)).body).toBe(vaultText().storageFull)
  expect(pendingSaves().size).toBe(0)
  get.mockRestore()
  expect((await second.reader.ensureFileContent(file)).dataUrl).toBe(one.dataUrl)
})

it('does not offer an opened file back to the vault before it is stored', async () => {
  await storedByFirstDevice()
  const uploads = partPuts()
  const second = device(empty, {})
  await second.vault.restoreNow()
  await second.reader.ensureFileContent(second.file('one'))
  second.setSnapshot(s => ({ ...s, files: s.files.map(f => stampFilePatch(f, { starred: true }, '2025-01-02T00:00:00.000Z', 'b')) }))
  await second.vault.saveNow()
  expect(second.vault.getView().status).toBe('saved')
  expect(partPuts()).toBe(uploads)
  expect(omittedFiles()).toEqual([])
})

it('downloads only what is kept offline, including through a folder', async () => {
  await storedByFirstDevice()
  const second = device(empty, {})
  setOfflineItem('two', true)
  await second.vault.restoreNow()
  expect(Object.values(second.cache.ref.current)).toEqual([two.dataUrl])
  setOfflineItem('two', false)
  setOfflineItem('dir', true)
  await second.vault.restoreNow()
  expect(Object.values(second.cache.ref.current).sort()).toEqual([one.dataUrl, two.dataUrl].sort())
})

it('explains a file that cannot be downloaded instead of reporting it as broken', async () => {
  await storedByFirstDevice()
  const second = device(empty, {})
  await second.vault.restoreNow()
  second.setSnapshot(s => ({ ...s, files: [...s.files, { ...one, id: 'new', checksum: 'a'.repeat(64), dataUrl: undefined }, { ...one, id: 'big', checksum: 'b'.repeat(64), size: limit, dataUrl: undefined }] }))
  const failure = (id: string) => second.reader.ensureFileContent(second.file(id)).catch((error: unknown) => error)
  expect(await failure('new')).toEqual(new RemoteContentError(vaultText().notStored))
  expect(await failure('big')).toEqual(new RemoteContentError(vaultText().tooLarge))
  provider.depart('provider-a')
  expect(await failure('one')).toEqual(new RemoteContentError(vaultText().unreachable))
  provider.arrive('provider-a')
  expect((await second.reader.ensureFileContent(second.file('one'))).dataUrl).toBe(one.dataUrl)
})

it('never loads vault contents for background previews or for an upload', async () => {
  await storedByFirstDevice()
  const second = device(empty, {})
  await second.vault.restoreNow()
  second.reader.preloadFileContent(second.file('one'))
  await expect(second.reader.ensureFileContent(second.file('one'), { fromVault: false })).rejects.toThrow()
  expect(await onDemandParts(parts).read('f:' + one.checksum)).toBeNull()
  expect(second.cache.ref.current).toEqual({})
})

it('repairs contents the vault lost from a device that still has them', async () => {
  const first = await storedByFirstDevice()
  provider.heads.clear()
  await first.vault.restoreNow()
  await first.vault.saveNow()
  const second = device(empty, {})
  await second.vault.restoreNow()
  expect((await second.reader.ensureFileContent(second.file('two'))).dataUrl).toBe(two.dataUrl)
})

it('uploads every local file when the vault code changes', async () => {
  await storedByFirstDevice()
  const second = device(empty, {})
  await second.vault.restoreNow()
  await second.reader.ensureFileContent(second.file('one'))
  code = generateVaultCode()
  expect(second.vault.importCode(code)).toBe(true)
  await second.vault.saveNow()
  const third = device(empty, {})
  await third.vault.restoreNow()
  expect((await third.reader.ensureFileContent(third.file('one'))).dataUrl).toBe(one.dataUrl)
})

it('keeps contents in the vault while a file is in the trash and drops them after a purge', async () => {
  const deletedAt = new Date().toISOString()
  const deleted = stampFilePatch(one, { deletedAt }, deletedAt, 'a')
  const first = await storedByFirstDevice({ ...full, files: [deleted, two] })
  expect(first.vault.getView().parts).toMatchObject({ stored: 2, omitted: 0 })
  const ids = async () => parts.list(await createVaultAdapter().snapshot()).map(part => part.id)
  expect(await ids()).toContain('f:' + one.checksum)
  first.setSnapshot(s => purgeFromTrash(s, [{ type: 'file', id: 'one' }], new Date().toISOString(), 'a').snapshot)
  expect(await ids()).toEqual(['f:' + two.checksum])
  await first.vault.saveNow()
  expect(first.vault.getView().status).toBe('saved')
})

it('reports only files other devices cannot get', async () => {
  const big = { ...one, id: 'big', checksum: 'b'.repeat(64), size: limit }
  const first = await storedByFirstDevice({ ...full, files: [one, big] })
  const omitted = omittedFiles()
  expect(omitted).toEqual(['f:' + big.checksum])
  const vault = { active: true, omitted: new Set(omitted) }
  const here = { ...vault, local: true, shared: false }
  expect(filePlacement(big, here)).toBe('local-only')
  expect(filePlacement(one, here)).toBeUndefined()
  expect(filePlacement(big, { ...here, shared: true })).toBeUndefined()
  expect(filePlacement(big, { ...here, active: false })).toBeUndefined()
  first.setSnapshot(s => stripSnapshotFileContent(s))
  const second = device(empty, {})
  await second.vault.restoreNow()
  expect(loadAppState('tc-storage').omitted).toEqual([])
  expect(filePlacement(big, { ...vault, local: false, shared: false })).toBe('elsewhere')
  expect(filePlacement(one, { ...vault, local: false, shared: false })).toBe('remote')
})
