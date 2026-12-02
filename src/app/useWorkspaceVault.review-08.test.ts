import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceVaultHost } from './useWorkspaceVault.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stampFilePatch } from '../storage/crdt.js'
import { stripSnapshotFileContent } from '../storage/domain.js'
import { loadStoredSnapshot, persistSnapshot } from '../storage/localSnapshot.js'
import { createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'
import { projectWorkspace } from '../vault/state.js'

afterEach(() => vi.unstubAllGlobals())

it('does not acknowledge a restore that loses a recent deletion on reload under quota', async () => {
  const disk = new Map<string, string>()
  let capacity = Infinity
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > capacity) throw new Error('QuotaExceededError')
      disk.set(k, v)
    } })
  const base = empty()
  base.folders[0].shareEnabled = false
  const original = await file(Uint8Array.of(1))
  base.files = [original]
  const at = '2026-10-13T00:00:00.000Z'
  const remote = { ...base, files: [stampFilePatch(original, { deletedAt: at }, at, 'remote')] }
  const ref = { current: base }
  const off = registerVaultHost(createWorkspaceVaultHost({ current: {
    snapshotRef: ref, setSnapshot: update => { ref.current = typeof update === 'function' ? update(ref.current) : update },
    folderKeysRef: { current: {} }, setFolderKeys: vi.fn(), fileContentCacheRef: { current: {} },
    setFileContentCache: vi.fn(), hasPinnedFileContent: async () => false, ensureFileContent: vi.fn(), nodeId: 'local', roomIds: [] } }))
  try {
    persistSnapshot(base)
    capacity = JSON.stringify(stripSnapshotFileContent(base)).length
    const adapter = createVaultAdapter()
    const captured = await adapter.snapshot()
    const merged = adapter.merge(captured, projectWorkspace(remote, {}))
    await expect(Promise.resolve().then(() => adapter.apply(merged))).rejects.toBeInstanceOf(Error)
    expect(ref.current.files[0].deletedAt).toBeUndefined()
    expect(loadStoredSnapshot('local', localStorage, Date.parse(at)).snapshot.files[0].id).toBe(original.id)
    capacity = Infinity
    await adapter.apply(merged)
    const reloaded = loadStoredSnapshot('local', localStorage, Date.parse(at))
    expect(reloaded.loadedFromStorage).toBe(true)
    expect(reloaded.snapshot.files.find(f => f.id === original.id)?.deletedAt).toBe(at)
  } finally { off() }
})
