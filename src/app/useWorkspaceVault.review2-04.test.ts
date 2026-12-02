import { afterEach, expect, it, vi } from 'vitest'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { createWorkspaceVaultHost } from '../app/useWorkspaceVault.js'
import { saveFolderKeys } from '../crypto/folderKeys.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'
import { restoredFileCid } from '../vault/localContent.js'
import { parts } from '../vault/parts.js'
import { projectWorkspace } from '../vault/state.js'

const pins = vi.hoisted(() => new Set<string>())
vi.mock('../storage/mistStorage.js', async original => ({ ...await original<object>(),
  loadMistModule: async () => ({ storage_is_pinned: (cid: string) => pins.has(cid) }),
  saveEncryptedFileToMist: async () => { pins.add('local-copy'); return 'local-copy' },
}))
afterEach(() => { pins.clear(); vi.unstubAllGlobals() })

it('can still locate a locally restored attachment when another device has a different folder key', async () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v) } })
  const bytes = Uint8Array.of(42)
  const base = empty(), item = { ...await file(bytes), dataUrl: undefined }
  const initial = stampFolderPatch(base.folders[0], { lastCid: 'old-folder' }, '2026-10-13T00:00:00.000Z', 'a')
  const ref = { current: { ...base, folders: [initial], files: [item] } as typeof base }
  const keys = { current: { root: 'former' } as Record<string, string> }
  const cache = { current: {} as Record<string, string> }
  saveFolderKeys(keys.current)
  const host = createWorkspaceVaultHost({ current: { snapshotRef: ref,
    setSnapshot: u => { ref.current = typeof u === 'function' ? u(ref.current) : u },
    folderKeysRef: keys, setFolderKeys: u => { keys.current = typeof u === 'function' ? u(keys.current) : u },
    fileContentCacheRef: cache, setFileContentCache: u => { cache.current = typeof u === 'function' ? u(cache.current) : u },
    hasPinnedFileContent: async () => false, ensureFileContent: vi.fn(), nodeId: 'a', roomIds: [] } })
  const off = registerVaultHost(host)
  try {
    const id = 'f:' + item.checksum
    await parts.write(id, bytes)
    cache.current = {}
    expect(await parts.has(id)).toBe(true)
    const adapter = createVaultAdapter()
    const published = stampFolderPatch(initial, { lastCid: 'new-folder' }, '2026-10-14T00:00:00.000Z', 'b')
    const newer = projectWorkspace({ ...ref.current, folders: [published] }, { root: 'rotated' })
    await adapter.apply(adapter.merge(await adapter.snapshot(), newer))
    expect(keys.current.root).toBe('former')
    expect(pins.has(restoredFileCid(item, 'former')!)).toBe(true)
    expect(await parts.has(id)).toBe(true)
  } finally { off() }
})
