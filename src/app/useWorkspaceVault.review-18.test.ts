import { expect, it, vi } from 'vitest'
import { createVault, generateVaultCode, saveSettings } from '@tik-choco/mistvault'
import { empty, manifest } from '../escrow/contentPackGcHarness.js'
import { EscrowTestServer } from '../escrow/storageTestTransport.js'
import { mergeFolderCheckpoint } from '../folder/folderCheckpoint.js'
import { useWorkspaceSetters } from './useWorkspaceVault.js'
import { projectWorkspace } from '../vault/state.js'
import { applyWorkspace, createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'

vi.mock('preact/hooks', async original => ({ ...await original<object>(), useCallback: (fn: unknown) => fn }))

it('keeps the acknowledged vault sequence when folder escrow reapplies identical portable data', async () => {
  const disk = new Map<string, string>()
  const storage: Storage = { getItem: k => disk.get(k) ?? null, setItem: (k,v) => { disk.set(k,v) },
    clear: () => disk.clear(), removeItem: k => { disk.delete(k) }, key: i => [...disk.keys()][i] ?? null,
    get length() { return disk.size } }
  saveSettings({ v: 1, mode: 'auto', room: '', rev: 0, code: generateVaultCode() }, storage)
  const snapshot = { current: empty() }
  const { setSnapshot } = useWorkspaceSetters(snapshot, update => {
    snapshot.current = typeof update === 'function' ? update(snapshot.current) : update
  }, { current: {} }, vi.fn())
  const checkpoint = manifest(snapshot.current)
  const off = registerVaultHost({ getSnapshot: () => snapshot.current,
    snapshot: () => projectWorkspace(snapshot.current, {}), appRooms: () => [],
    applyWorkspace: (next) => setSnapshot(s => applyWorkspace(s, next)),
    readFileBytes: vi.fn(), mayHaveFileBytes: () => false, hasFileBytes: vi.fn(), installFileBytes: vi.fn() })
  const adapter = createVaultAdapter()
  const server = new EscrowTestServer()
  const vault = createVault({ adapter, storage, transport: () => server.transport() })
  try {
    // Establish the folder checkpoint's normalized representation before the baseline upload.
    setSnapshot(s => mergeFolderCheckpoint(s, checkpoint))
    await vault.saveNow()
    const baseline = vault.getView().lastSeq
    expect(baseline).toBeGreaterThan(0)
    const before = await adapter.snapshot()
    setSnapshot(s => mergeFolderCheckpoint(s, checkpoint))
    expect(await adapter.snapshot()).toEqual(before)
    await vault.saveNow()
    expect(vault.getView().lastSeq).toBe(baseline)
  } finally { vault.dispose(); off() }
})
