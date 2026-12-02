import { afterEach, expect, it, vi } from 'vitest'
import { decryptJson, encryptJson } from '../crypto/crypto.js'
import { createWorkspaceVaultHost } from '../app/useWorkspaceVault.js'
import { ensureFolderKeys, saveFolderKeys } from '../crypto/folderKeys.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'
import { projectWorkspace } from '../vault/state.js'

afterEach(() => vi.unstubAllGlobals())

it('installs the supplied folder key before a new record can trigger normal key generation', async () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v) } })
  const base = empty(), ref = { current: { ...base, folders: [] } as typeof base }
  const keys = { current: {} as Record<string, string> }
  const off = registerVaultHost(createWorkspaceVaultHost({ current: { snapshotRef: ref,
    setSnapshot: u => {
      ref.current = typeof u === 'function' ? u(ref.current) : u
      keys.current = ensureFolderKeys(ref.current.folders, keys.current)
    },
    folderKeysRef: keys, setFolderKeys: u => { keys.current = typeof u === 'function' ? u(keys.current) : u },
    fileContentCacheRef: { current: {} }, setFileContentCache: vi.fn(), hasPinnedFileContent: async () => false, ensureFileContent: vi.fn(),
    nodeId: 'fresh', roomIds: [] } }))
  try {
    const adapter = createVaultAdapter()
    const key = '!known-folder-passphrase', body = await encryptJson({ text: 'recover me' }, key)
    const folder = stampFolderPatch(base.folders[0], { lastCid: 'published' }, '2026-10-13T00:00:00.000Z', 'a')
    const workspace = { ...base, folders: [folder] }
    await adapter.apply(adapter.merge(await adapter.snapshot(), projectWorkspace(workspace, { root: key })))
    // Normal useAppEffects behavior for each new live folder, then normal key persistence.
    keys.current = ensureFolderKeys(ref.current.folders, keys.current)
    saveFolderKeys(keys.current)
    expect(keys.current.root).toBe(key)
    await expect(decryptJson(body, (await adapter.snapshot()).folderKeys.root)).resolves.toEqual({ text: 'recover me' })
  } finally { off() }
})
