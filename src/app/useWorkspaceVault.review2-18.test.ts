import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceVaultHost } from '../app/useWorkspaceVault.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { persistSnapshot } from '../storage/localSnapshot.js'
import { createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'

afterEach(() => vi.unstubAllGlobals())

it('keeps a live folder when an older tab saves a snapshot from before its creation', async () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v) } })
  const stale = empty(), root = stale.folders[0]
  const newFolder = { ...root, id: 'new-folder', name: 'Only copy', shareEnabled: false }
  const ref = { current: { ...stale, folders: [root, newFolder] } }
  expect(persistSnapshot(ref.current)).toBe(true)
  const off = registerVaultHost(createWorkspaceVaultHost({ current: { snapshotRef: ref,
    setSnapshot: u => { ref.current = typeof u === 'function' ? u(ref.current) : u },
    folderKeysRef: { current: {} }, setFolderKeys: vi.fn(), fileContentCacheRef: { current: {} },
    setFileContentCache: vi.fn(), hasPinnedFileContent: async () => false, ensureFileContent: vi.fn(), nodeId: 'writer', roomIds: [] } }))
  try {
    const adapter = createVaultAdapter()
    expect((await adapter.snapshot()).folders.some(f => f.id === newFolder.id)).toBe(true)
    // The older tab only edited Root and has no deletion for the new folder.
    const rename = stampFolderPatch(root, { name: 'Edited in older tab' }, '2026-10-13T00:00:00.000Z', 'other')
    expect(persistSnapshot({ ...stale, folders: [rename] })).toBe(true)
    const backup = await adapter.snapshot()
    expect(backup.folders.find(f => f.id === root.id)?.name).toBe(root.name)
    expect(backup.folders.map(f => f.id)).toContain(newFolder.id)
  } finally { off() }
})
