import { afterEach, expect, it, vi } from 'vitest'
import { createFileContentActions } from '../app/appFileContentActions.js'
import { createWorkspaceVaultHost } from '../app/useWorkspaceVault.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stampFilePatch } from '../storage/crdt.js'
import type { StorageSnapshot } from '../storage/domain.js'
import { applyWorkspace } from '../vault/adapter.js'
import { parts } from '../vault/parts.js'
import { registerVaultHost } from '../vault/host.js'
import { projectWorkspace } from '../vault/state.js'

const pinned = vi.hoisted(() => new Set<string>())
vi.mock('../storage/mistStorage.js', async original => ({ ...await original<object>(),
  loadMistModule: async () => ({ storage_is_pinned: async (cid: string) => pinned.has(cid) }),
}))
afterEach(() => { pinned.clear(); vi.unstubAllGlobals() })

it('recognizes an ordinary pinned file that the application can open on this device without a provider', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  const base = empty(), bytes = Uint8Array.of(65)
  const stored = { ...await file(bytes), dataUrl: undefined, lastCid: 'ordinary-pinned-cid' }
  const snapshotRef = { current: { ...base, files: [stored] } as StorageSnapshot }
  const folderKeysRef = { current: { root: 'key' } }, fileContentCacheRef = { current: {} }
  const localBundle = { version: 1 as const, folder: base.folders[0], originNode: 'writer',
    exportedAt: stored.updatedAt, file: { ...stored, dataUrl: 'data:text/plain;base64,QQ==' } }
  const loadEncryptedFile = vi.fn(async (cid: string, key: string) => {
    if (!pinned.has(cid) || key !== 'key') throw new Error('Offline')
    return localBundle
  })
  const reader = createFileContentActions({ snapshotRef, folderKeysRef, fileContentCacheRef,
    fileShareKeysRef: { current: {} }, fileContentLoadsRef: { current: {} }, fileContentStorageRef: { current: {} },
    settingsRef: { current: { nodeId: 'writer', roomId: 'home', identity: null, autoConnect: false,
      profileName: '', avatarFileId: '', avatarUrl: '' } },
    loadEncryptedFile,
    saveEncryptedFile: async () => { pinned.add(stored.lastCid); return stored.lastCid },
    setFileContentCache: vi.fn(), setNotice: vi.fn(), setSnapshot: vi.fn(), startDownloadProgress: () => 0,
    startFileLoadProgress: () => '', updateDownloadProgress: vi.fn(), finishDownloadProgress: vi.fn(),
    finishFileLoadProgress: vi.fn(), failDownloadProgress: vi.fn(), failFileLoadProgress: vi.fn(),
  })
  const off = registerVaultHost(createWorkspaceVaultHost({ current: { snapshotRef, folderKeysRef,
    fileContentCacheRef, setFileContentCache: vi.fn(), setSnapshot: vi.fn(), setFolderKeys: vi.fn(),
    hasPinnedFileContent: reader.hasPinnedFileContent, ensureFileContent: reader.ensureFileContent, nodeId: 'writer', roomIds: [] } }))
  try {
    await reader.ensureFolderFilesStored(base.folders[0], [localBundle.file], 'key')
    expect(Object.keys(fileContentCacheRef.current)).toEqual([])
    expect(await parts.has('f:' + stored.checksum)).toBe(true)
    expect(loadEncryptedFile).not.toHaveBeenCalled()
    expect((await reader.ensureFileContent(stored)).dataUrl).toBe(localBundle.file.dataUrl)
    const moved = stampFilePatch(stored, { folderId: 'archive' }, '2026-10-13T00:00:00.000Z', 'other')
    snapshotRef.current = applyWorkspace(snapshotRef.current, projectWorkspace({
      ...base, folders: [...base.folders, { ...base.folders[0], id: 'archive' }], files: [moved],
    }, {}))
    loadEncryptedFile.mockClear()
    expect(await parts.has('f:' + stored.checksum)).toBe(true)
    expect(loadEncryptedFile).not.toHaveBeenCalled()
    folderKeysRef.current.root = 'wrong-key'
    expect(await parts.has('f:' + stored.checksum)).toBe(false)
    pinned.clear()
    loadEncryptedFile.mockClear()
    expect(await parts.has('f:' + stored.checksum)).toBe(false)
    expect(loadEncryptedFile).not.toHaveBeenCalled()
  } finally { off() }
})
