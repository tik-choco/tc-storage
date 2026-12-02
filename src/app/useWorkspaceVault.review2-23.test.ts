import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceVaultHost } from '../app/useWorkspaceVault.js'
import { saveFolderKeys } from '../crypto/folderKeys.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'

afterEach(() => vi.unstubAllGlobals())

it('keeps the latest in-memory key when this same tab persisted its preceding key between vault saves', async () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (id: string) => storage.get(id) ?? null,
    setItem: (id: string, value: string) => { storage.set(id, value) },
  })
  const keys = { current: { root: 'first' } as Record<string, string> }
  expect(saveFolderKeys(keys.current)).toBe(true)
  const unregister = registerVaultHost(createWorkspaceVaultHost({ current: {
    snapshotRef: { current: empty() }, setSnapshot: vi.fn(),
    folderKeysRef: keys,
    setFolderKeys: change => { keys.current = typeof change === 'function' ? change(keys.current) : change },
    fileContentCacheRef: { current: {} }, setFileContentCache: vi.fn(),
    hasPinnedFileContent: async () => false, ensureFileContent: vi.fn(), nodeId: 'a', roomIds: [],
  } }))
  try {
    const adapter = createVaultAdapter()
    expect((await adapter.snapshot()).folderKeys.root).toBe('first')
    keys.current = { root: 'intermediate' }
    expect(saveFolderKeys(keys.current)).toBe(true)
    // The next edit is already active and its ordinary persistence effect has not run yet.
    keys.current = { root: 'latest' }
    const captured = await adapter.snapshot()
    expect({ active: keys.current.root, exported: captured.folderKeys.root })
      .toEqual({ active: 'latest', exported: 'latest' })
  } finally { unregister() }
})
