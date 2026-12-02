import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVault, deriveAutoRoom, generateVaultCode, saveSettings, sha256, stableStringify } from '@tik-choco/mistvault'
import { makeFileFromDataUrl, makeFolder, type StorageSnapshot } from '../storage/domain.js'
import { stampFilePatch, stampFolderPatch } from '../storage/crdt.js'
import type { SetState } from '../app/appControllerTypes.js'
import { createWorkspaceVaultHost, useWorkspaceSetters } from '../app/useWorkspaceVault.js'
import { createFileContentActions } from '../app/appFileContentActions.js'
import { loadFolderKeys, saveFolderKeys } from '../crypto/folderKeys.js'
import { registerVaultHost } from './host.js'
import { createVaultAdapter } from './adapter.js'
import { vaultText } from './i18n.js'
import { parseVaultState, projectWorkspace, mergeVaultStates } from './state.js'
import { parts } from './parts.js'
import { EscrowTestServer } from '../escrow/storageTestTransport.js'

const mist = vi.hoisted(() => ({ storage_is_pinned: vi.fn(), storage_get: vi.fn(), save: vi.fn() }))
vi.mock('../storage/mistStorage.js', async original => ({ ...await original<object>(),
  loadMistModule: async () => mist, saveEncryptedFileToMist: mist.save }))
vi.mock('preact/hooks', async original => ({ ...await original<object>(), useCallback: (f: unknown) => f }))

const at = '2025-01-01T00:00:00.000Z', later = '2025-01-02T00:00:00.000Z'
const bytes = new TextEncoder().encode('body')
const folder = makeFolder({ id: 'dir', name: 'Folder', parentId: null, roomId: 'app', nodeId: 'a', color: 'blue', now: at })
const file = makeFileFromDataUrl({ id: 'one', folderId: 'dir', name: 'one', now: at, nodeId: 'a',
  checksum: await sha256(bytes), mimeType: 'text/plain', size: bytes.length, dataUrl: 'data:text/plain;base64,Ym9keQ==' })
const base: StorageSnapshot = { folders: [folder], files: [file], scopeTombstones: [], activity: [], clock: 1, originNode: 'a' }
function state() { return projectWorkspace(base, { dir: 'local-key' }) }
function cell<T>(initial: T) {
  const ref = { current: initial }
  const set: SetState<T> = update => {
    ref.current = typeof update === 'function' ? (update as (current: T) => T)(ref.current) : update
  }
  return { ref, set }
}
const cleanup: (() => void)[] = []
function mount(snapshot = base, initialKeys: Record<string, string> = { dir: 'local-key' }) {
  const workspace = cell(snapshot), keys = cell(initialKeys), cache = cell<Record<string, string>>({})
  const setters = useWorkspaceSetters(workspace.ref, workspace.set, keys.ref, keys.set)
  const ensure = vi.fn(async () => file)
  const host = createWorkspaceVaultHost({ current: { ...setters, snapshotRef: workspace.ref, folderKeysRef: keys.ref,
    fileContentCacheRef: cache.ref, setFileContentCache: cache.set, roomIds: ['app'], nodeId: 'a', hasPinnedFileContent: async () => false, ensureFileContent: ensure } })
  saveFolderKeys(initialKeys)
  cleanup.push(registerVaultHost(host))
  return { workspace, keys, cache, ensure, host, ...setters }
}
function newDeviceStorage(): Storage {
  const data = new Map<string, string>()
  return { getItem: k => data.get(k) ?? null, setItem: (k, v) => { data.set(k, v) },
    removeItem: k => { data.delete(k) }, key: n => [...data.keys()][n] ?? null,
    clear: () => data.clear(), get length() { return data.size } }
}
beforeEach(() => {
  vi.stubGlobal('localStorage', newDeviceStorage())
  vi.resetAllMocks()
})

it('saves using a sibling app’s shared settings and restores the tree, key and bytes on a fresh device', async () => {
  const provider = new EscrowTestServer(), code = generateVaultCode()
  const connect = () => createVault({ adapter: createVaultAdapter(), storage: localStorage, transport: () => provider.transport() })
  mount()
  saveSettings({ v: 1, mode: 'auto', room: '', rev: 0, code }, localStorage)
  const source = connect()
  try {
    await source.saveNow()
    expect(source.getView()).toMatchObject({ room: await deriveAutoRoom('tc-vault', code), lastSeq: 1, parts: { stored: 1, omitted: 0 } })
  } finally { source.dispose() }
  vi.stubGlobal('localStorage', newDeviceStorage())
  const fresh = mount({ ...base, folders: [], files: [] }, {})
  mist.save.mockResolvedValue('local-pinned-copy')
  const target = connect()
  try {
    expect(target.importCode(code)).toBe(true)
    target.enable()
    await target.restoreNow()
    expect(target.getView()).toMatchObject({ lastSeq: 1, parts: { pending: 0 } })
    expect(fresh.workspace.ref.current.files[0].checksum).toBe(file.checksum)
    expect(fresh.workspace.ref.current.folders[0].id).toBe(folder.id)
    expect(saveFolderKeys(fresh.keys.ref.current)).toBe(true)
    expect(loadFolderKeys()).toEqual({ dir: 'local-key' })
    expect(Object.values(fresh.cache.ref.current)).toEqual([file.dataUrl])
  } finally { target.dispose() }
})
afterEach(() => { for (const off of cleanup.splice(0)) off(); vi.unstubAllGlobals() })

describe('portable workspace', () => {
  it('round trips only workspace metadata, scope exits and folder keys', () => {
    const published = stampFolderPatch(folder, { lastCid: 'local-folder', lastSavedAt: later, lastSharedAt: later }, later, 'a')
    const uploaded = stampFilePatch(file, { lastCid: 'local-file', lastShareCid: 'local-share' }, later, 'a')
    const scoped = { ...base, folders: [published], files: [uploaded],
      scopeTombstones: [{ scopeId: 'old', folders: [], files: [stampFilePatch(uploaded, { deletedAt: later }, later, 'a')] }] }
    const s = projectWorkspace(scoped, { dir: 'key' })
    expect(parseVaultState(JSON.parse(JSON.stringify(s)))).toEqual(s)
    expect(Object.keys(s).sort()).toEqual(['files', 'folderKeys', 'folders', 'schema', 'scopeTombstones'])
    expect(JSON.stringify(s)).not.toMatch(/lastCid|lastShareCid|lastSavedAt|lastSharedAt|dataUrl|base64|originNode|activity|clock/)
    expect(s.folders[0].sharedRoomId).toBe(folder.sharedRoomId)
    expect(s.files[0].updatedAt).toBe(at)
    expect(parseVaultState({ ...s, folders: [published] })).toEqual(s)
  })
  it.each([
    (s: ReturnType<typeof state>) => ({ ...s, schema: 'other' }),
    s => ({ ...s, files: 'bad' }),
    s => ({ ...s, folders: [...s.folders, ...s.folders] }),
    s => ({ ...s, files: [{ ...s.files[0], size: -3 }] }),
    s => ({ ...s, files: [{ ...s.files[0], dataUrl: 'private' }] }),
    s => ({ ...s, files: [{ ...s.files[0], checksum: 'bad' }] }),
    s => ({ ...s, files: [{ ...s.files[0], fieldVersions: {} }] }),
    s => ({ ...s, files: [{ ...s.files[0], fieldVersions: { checksum: { updatedAt: '2999-01-01T00:00:00.000Z', nodeId: 'a' } } }] }),
    s => ({ ...s, folders: [{ ...s.folders[0], lastSavedAt: 'bad' }] }),
    s => ({ ...s, files: [{ ...s.files[0], updatedAt: '2999-01-01T00:00:00.000Z' }] }),
    s => ({ ...s, scopeTombstones: [{ scopeId: 'old', folders: [], files: s.files }] }),
    s => ({ ...s, folderKeys: JSON.parse('{"__proto__":"x"}') }),
    s => ({ ...s, folderKeys: { dir: 42 } }),
    s => ({ ...s, files: Array(50001).fill(s.files[0]) }),
  ])('rejects invalid checkpoint %#', change => {
    expect(() => parseVaultState(change(state()))).toThrow()
  })
  it('merges independent fields, whole-workspace tombstones, scoped history and keys in both orders', () => {
    const a = projectWorkspace({ ...base, folders: [stampFolderPatch(folder, { color: 'rose' }, later, 'a')] }, { dir: 'a', other: 'b' })
    const tombstone = stampFilePatch(file, { deletedAt: later }, later, 'b')
    const b = projectWorkspace({ ...base, files: [tombstone], folders: [stampFolderPatch(folder, { name: 'renamed' }, later, 'b')],
      scopeTombstones: [{ scopeId: 'old', folders: [], files: [tombstone] }] }, { dir: 'z' })
    const before = stableStringify([a,b])
    const result = mergeVaultStates(a, b)
    expect(result).toEqual(mergeVaultStates(b, a))
    expect(mergeVaultStates(result, result)).toEqual(result)
    expect(stableStringify([a,b])).toBe(before)
    expect(result.folderKeys).toEqual({ dir: 'a' })
    expect(result.folders[0]).toMatchObject({ name: 'renamed', color: 'rose', fieldVersions: { color: { nodeId: 'a' }, name: { nodeId: 'b' } } })
    expect(result.files[0].deletedAt).toBe(later)
    expect(result.scopeTombstones).toEqual(b.scopeTombstones)
  })
  it('resolves mismatched values with identical legacy stamps and independent creation stamps deterministically', () => {
    const a = state()
    const b = projectWorkspace({ ...base, folders: [{ ...folder, name: 'other' }],
      files: [makeFileFromDataUrl({ ...file, dataUrl: file.dataUrl!, nodeId: 'b', now: later })] }, {})
    expect(mergeVaultStates(a,b)).toEqual(mergeVaultStates(b,a))
  })
})

describe('live restore', () => {
  it('waits for mount, preserves local keys, and merges fields against the live workspace during apply', async () => {
    const adapter = createVaultAdapter()
    const pending = adapter.snapshot()
    const app = mount(), local = await pending
    const incoming = projectWorkspace({ ...base, files: [stampFilePatch(file, { name: 'remote', starred: true }, later, 'z')],
      folders: [stampFolderPatch(folder, { name: 'remote folder' }, later, 'z'), { ...folder, id: 'extra' }] }, { dir: 'z-remote', extra: 'new' })
    const merged = adapter.merge(local, incoming)
    const edited = stampFilePatch(file, { name: 'typed while restoring' }, '2025-01-03T00:00:00.000Z', 'b')
    app.setSnapshot({ ...base, files: [edited] })
    expect(adapter.apply(merged)).toBeUndefined()
    expect(app.workspace.ref.current.files[0]).toMatchObject({ name: edited.name, starred: true, dataUrl: file.dataUrl })
    expect(app.workspace.ref.current.folders.find(f => f.id === 'dir')?.name).toBe('remote folder')
    expect(app.keys.ref.current).toEqual({ dir: 'local-key', extra: 'new' })
    expect((await adapter.snapshot()).folderKeys.dir).toBe('local-key')
  })
  it('notifies synchronously only when a portable record or participating key changes', () => {
    const app = mount(), cb = vi.fn(), off = createVaultAdapter().subscribe(cb)
    try {
      app.setSnapshot(s => ({ ...s, activity: [...s.activity], clock: s.clock + 1 }))
      app.setSnapshot(s => ({ ...s,
        folders: [stampFolderPatch(folder, { lastCid: 'local-cid', lastSavedAt: later, lastSharedAt: later }, later, 'publisher')],
        files: [stampFilePatch(file, { lastShareCid: 'local-share', dataUrl: undefined }, later, 'publisher')] }))
      app.setFolderKeys(previous => ({ ...previous, absent: 'unused' }))
      expect(cb).not.toHaveBeenCalled()
      app.setSnapshot(s => ({ ...s, files: [] }))
      app.setFolderKeys({ dir: 'changed' })
      expect(cb).toHaveBeenCalledTimes(2)
    } finally { off() }
  })
})

describe('content parts', () => {
  const id = 'f:' + file.checksum
  it('keeps orphan content pending until the folder and key arrive', async () => {
    const provider = new EscrowTestServer(), code = generateVaultCode()
    const connect = () => createVault({ adapter: createVaultAdapter(), storage: localStorage, transport: () => provider.transport() })
    mount({ ...base, folders: [] }, {})
    saveSettings({ v: 1, mode: 'auto', room: '', rev: 0, code }, localStorage)
    const source = connect()
    try { await source.saveNow(); expect(source.getView().parts.stored).toBe(1) } finally { source.dispose() }
    vi.stubGlobal('localStorage', newDeviceStorage())
    const fresh = mount({ ...base, folders: [], files: [] }, {})
    saveSettings({ v: 1, mode: 'auto', room: '', rev: 0, code }, localStorage)
    const target = connect()
    try {
      await target.restoreNow()
      expect(target.getView()).toMatchObject({ lastSeq: 1, parts: { pending: 1 } })
      expect(fresh.workspace.ref.current.files[0].deletedAt).toBeUndefined()
      expect(mist.save).not.toHaveBeenCalled()
      fresh.setFolderKeys({ dir: 'arrived-key' })
      fresh.setSnapshot(s => ({ ...s, folders: [folder] }))
      mist.save.mockResolvedValue('orphan-copy')
      await target.restoreNow()
      expect(target.getView().parts.pending).toBe(0)
      expect(await parts.has(id)).toBe(true)
      expect(mist.save).toHaveBeenCalledOnce()
    } finally { target.dispose() }
  })
  it('lists byte sizes once per live checksum, including oversized files', () => {
    const s = state()
    s.files.push({ ...file, id: 'two' }, { ...file, checksum: 'a'.repeat(64), deletedAt: later },
      { ...file, checksum: 'b'.repeat(64), size: 33554432 })
    expect(parts.list(s)).toEqual(expect.arrayContaining([{ id, size: 4 }, { id: 'f:' + 'b'.repeat(64), size: 33554432 }]))
    expect(parts.list(s)).toHaveLength(2)
    expect(parts.maxBytes).toBeUndefined()
  })
  it('reads through the verified file resolver and rejects corruption and malformed IDs', async () => {
    const app = mount()
    expect(await parts.read(id)).toEqual(bytes)
    app.ensure.mockResolvedValue({ ...file, dataUrl: 'data:text/plain;base64,YmFk' })
    await expect(parts.read(id)).rejects.toThrow(vaultText().invalidPart)
    await expect(parts.read('bad')).rejects.toThrow()
    await expect(parts.has('bad')).rejects.toThrow()
    await expect(parts.write('bad', bytes)).rejects.toThrow()
    await expect(parts.write(id, new Uint8Array(4))).rejects.toThrow()
    expect(mist.save).not.toHaveBeenCalled()
    app.ensure.mockRejectedValue(new Error('unavailable'))
    expect(await parts.read(id)).toBeNull()
  })
  it('uses only local probes, installs one pinned bundle for duplicates, and opens it after a cold reload', async () => {
    const portable = state().files[0]
    const app = mount({ ...base, files: [portable, { ...portable, id: 'alias' }] })
    mist.storage_is_pinned.mockImplementation(async cid => cid === 'restored')
    mist.save.mockResolvedValue('restored')
    expect(await parts.has(id)).toBe(false)
    await parts.write(id, bytes)
    expect(Object.keys(app.cache.ref.current)).toHaveLength(2)
    expect(mist.save).toHaveBeenCalledTimes(1)
    expect(app.workspace.ref.current.files[0].lastCid).toBeUndefined()
    app.cache.ref.current = {}
    expect(await parts.has(id)).toBe(true)
    expect(mist.storage_get).not.toHaveBeenCalled()
    expect(app.ensure).not.toHaveBeenCalled()
    const loadEncryptedFile = vi.fn().mockResolvedValue({ file })
    const reader = createFileContentActions({ snapshotRef: app.workspace.ref, folderKeysRef: app.keys.ref,
      settingsRef: { current: { nodeId: 'a', roomId: 'home', identity: null, autoConnect: false, profileName: '', avatarFileId: '', avatarUrl: '' } },
      fileShareKeysRef: { current: {} }, fileContentCacheRef: app.cache.ref,
      setFileContentCache: app.cache.set, fileContentLoadsRef: { current: {} }, loadEncryptedFile,
      setNotice: vi.fn(), setSnapshot: app.workspace.set, startDownloadProgress: () => 0, startFileLoadProgress: () => '',
      finishDownloadProgress: vi.fn(), finishFileLoadProgress: vi.fn(), updateDownloadProgress: vi.fn(),
      failDownloadProgress: vi.fn(), failFileLoadProgress: vi.fn(),
    })
    const alias = app.workspace.ref.current.files[1]
    expect(reader.canResolveFileContent(alias)).toBe(true)
    expect((await reader.ensureFileContent(alias)).dataUrl).toBe(file.dataUrl)
    expect(loadEncryptedFile).toHaveBeenCalledWith('restored', 'local-key', { nodeId: 'a' })
  })
})
