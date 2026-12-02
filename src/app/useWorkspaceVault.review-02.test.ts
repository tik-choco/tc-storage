import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceVaultHost } from './useWorkspaceVault.js'
import type { SetState } from './appControllerTypes.js'
import { loadFolderKeys, saveFolderKeys } from '../crypto/folderKeys.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { createVaultAdapter } from '../vault/adapter.js'
import { registerVaultHost } from '../vault/host.js'
import { projectWorkspace } from '../vault/state.js'

afterEach(() => vi.unstubAllGlobals())

it('adds a missing vault key in memory and leaves persistence to the normal settings effect', async () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => disk.set(k, v) })
  const snapshotRef = { current: empty() }
  const keys = { current: { root: 'original' } as Record<string, string> }
  const setFolderKeys: SetState<Record<string, string>> = update => {
    keys.current = typeof update === 'function' ? update(keys.current) : update
  }
  const off = registerVaultHost(createWorkspaceVaultHost({ current: { snapshotRef,
    folderKeysRef: keys, setFolderKeys, setSnapshot: update => {
      snapshotRef.current = typeof update === 'function' ? update(snapshotRef.current) : update
    }, fileContentCacheRef: { current: {} }, setFileContentCache: vi.fn(),
    hasPinnedFileContent: async () => false, ensureFileContent: vi.fn(), roomIds: [], nodeId: 'a' } }))
  try {
    saveFolderKeys(keys.current)
    const adapter = createVaultAdapter()
    const captured = await adapter.snapshot()
    const root = snapshotRef.current.folders[0]
    const remote = projectWorkspace({ ...snapshotRef.current, folders: [root, { ...root, id: 'second' }] },
      { root: 'incoming', second: 'second-key' })
    const next = adapter.merge(captured, remote)
    const previous = keys.current
    localStorage.setItem('tc-storage-folder-keys-v1', JSON.stringify({ root: 'rotated', absent: 'retained', unrelated: 'other-tab' }))
    await adapter.apply(next)
    expect(loadFolderKeys()).toEqual({ root: 'rotated', absent: 'retained', unrelated: 'other-tab' })
    expect(keys.current).toEqual({ ...previous, second: 'second-key' })
    expect(saveFolderKeys(keys.current, snapshotRef.current.folders.map(f => f.id))).toBe(true)
    expect(loadFolderKeys()).toEqual(keys.current)
  } finally { off() }
})
