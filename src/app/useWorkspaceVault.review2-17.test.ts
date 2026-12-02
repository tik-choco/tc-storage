import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceVaultHost } from '../app/useWorkspaceVault.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { registerVaultHost } from '../vault/host.js'
import { parts } from '../vault/parts.js'

const pins = vi.hoisted(() => new Set<string>())
vi.mock('../storage/mistStorage.js', async original => ({ ...await original<object>(),
  loadMistModule: async () => ({ storage_is_pinned: (cid: string) => pins.has(cid),
    storage_unpin: async (cid: string) => { pins.delete(cid) } }),
  saveEncryptedFileToMist: async () => {
    // The production writer uses fresh encryption randomness on each call.
    const cid = crypto.randomUUID()
    pins.add(cid)
    return cid
  },
}))
afterEach(() => { pins.clear(); vi.unstubAllGlobals() })

it('does not accumulate unreachable pinned bundles on each retry when persisting the locator fails', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null,
    setItem: () => { throw new DOMException('storage full', 'QuotaExceededError') } })
  const bytes = Uint8Array.of(65), item = await file(bytes), id = 'f:' + item.checksum
  const off = registerVaultHost(createWorkspaceVaultHost({ current: { snapshotRef: { current: { ...empty(), files: [item] } },
    folderKeysRef: { current: { root: 'key' } }, fileContentCacheRef: { current: {} }, setSnapshot: vi.fn(),
    setFolderKeys: vi.fn(), setFileContentCache: vi.fn(), hasPinnedFileContent: async () => false, ensureFileContent: vi.fn(), roomIds: [], nodeId: 'local' } }))
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(parts.write(id, bytes)).rejects.toMatchObject({ name: 'QuotaExceededError' })
    }
    expect(await parts.has(id)).toBe(false)
    expect(pins.size).toBe(0)
  } finally { off() }
})
