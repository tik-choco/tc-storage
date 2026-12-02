import { afterEach, expect, it, vi } from 'vitest'
import { createVault, generateVaultCode, saveSettings } from '@tik-choco/mistvault'
import { createWorkspaceVaultHost } from './useWorkspaceVault.js'
import { loadFolderKeys } from '../crypto/folderKeys.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { EscrowTestServer } from '../escrow/storageTestTransport.js'
import { loadStoredSnapshot } from '../storage/localSnapshot.js'
import { createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'
import { mergeVaultStates, projectWorkspace } from '../vault/state.js'

afterEach(() => vi.unstubAllGlobals())

it('keeps the merged key in the acknowledged vault while preserving each existing device key', async () => {
  const provider = new EscrowTestServer()
  const code = generateVaultCode()
  const base = empty()
  function device(key?: string, disk = new Map<string, string>()) {
    const storage: Storage = {
      getItem: k => disk.get(k) ?? null, setItem: (k, v) => { disk.set(k, v) },
      key: i => [...disk.keys()][i] ?? null, removeItem: k => { disk.delete(k) },
      clear: () => disk.clear(), get length() { return disk.size },
    }
    vi.stubGlobal('localStorage', storage)
    const saved = loadStoredSnapshot('local')
    const snapshot = { current: saved.loadedFromStorage ? saved.snapshot : key ? base : { ...base, folders: [] } }
    if (key) storage.setItem('tc-storage-folder-keys-v1', JSON.stringify({ root: key }))
    const keys = { current: loadFolderKeys() }
    const off = registerVaultHost(createWorkspaceVaultHost({ current: {
      snapshotRef: snapshot, folderKeysRef: keys, fileContentCacheRef: { current: {} },
      setSnapshot: u => { snapshot.current = typeof u === 'function' ? u(snapshot.current) : u },
      setFolderKeys: u => { keys.current = typeof u === 'function' ? u(keys.current) : u },
      ensureFileContent: vi.fn(), hasPinnedFileContent: vi.fn(), setFileContentCache: vi.fn(),
      roomIds: [], nodeId: 'local',
    } }))
    saveSettings({ v: 1, mode: 'auto', room: '', rev: 0, code }, storage)
    const vault = createVault({ adapter: createVaultAdapter(), transport: () => provider.transport(), storage })
    return { vault, keys, disk, close() { vault.dispose(); off() } }
  }

  const expected = mergeVaultStates(projectWorkspace(base, { root: 'alpha' }), projectWorkspace(base, { root: 'zulu' }))
  expect(expected.folderKeys.root).toBe('alpha')

  const a = device('alpha')
  try {
    await a.vault.saveNow()
    expect(a.vault.getView().lastSeq).toBe(1)
  } finally { a.close() }

  const b = device('zulu')
  try {
    await b.vault.restoreNow()
    expect(b.keys.current.root).toBe('zulu')
    await b.vault.saveNow()
    expect(b.vault.getView().lastSeq).toBeGreaterThan(1)
  } finally { b.close() }

  const restarted = device(undefined, b.disk)
  try {
    expect(restarted.keys.current.root).toBe('zulu')
    expect((await createVaultAdapter().snapshot()).folderKeys.root).toBe(expected.folderKeys.root)
  } finally { restarted.close() }

  const fresh = device()
  try {
    await fresh.vault.restoreNow()
    expect(fresh.vault.getView().lastSeq).toBeGreaterThan(1)
    expect(fresh.keys.current.root).toBe(expected.folderKeys.root)
  } finally { fresh.close() }
})
