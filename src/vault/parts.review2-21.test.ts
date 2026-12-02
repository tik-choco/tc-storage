import { afterEach, expect, it, vi } from 'vitest'
import { createFileContentActions } from '../app/appFileContentActions.js'
import { createWorkspaceVaultHost } from '../app/useWorkspaceVault.js'
import { decryptJson, encryptJson } from '../crypto/crypto.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stampFilePatch } from '../storage/crdt.js'
import type { FileBundle, StorageSnapshot } from '../storage/domain.js'
import { createVaultAdapter } from './adapter.js'
import { registerVaultHost } from './host.js'
import { parts } from './parts.js'
import { projectWorkspace } from './state.js'

const save = vi.hoisted(() => vi.fn())
vi.mock('../storage/mistStorage.js', async original => ({ ...await original<object>(),
  loadMistModule: async () => ({ storage_is_pinned: async (cid: string) => cid === 'local-copy' }),
  saveEncryptedFileToMist: save,
}))
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals() })

it('opens the edited bytes under the destination key after merging an independent move', async () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v) } })
  const base = empty(), source = { ...base.folders[0], shareEnabled: false }
  const destination = { ...source, id: 'archive' }
  const bytes = Uint8Array.of(66)
  const original = await file(Uint8Array.of(65)), modified = await file(bytes)
  const at = '2026-10-13T00:00:00.000Z', keys = { root: 'source-key', archive: 'archive-key' }
  const moved = stampFilePatch(original, { folderId: destination.id, lastCid: 'archive-A' }, at, 'mover')
  const edited = stampFilePatch(original, { checksum: modified.checksum, size: 1, version: 2, lastCid: 'source-B' }, at, 'editor')
  const snapshotRef = { current: { ...base, folders: [source, destination], files: [moved] } as StorageSnapshot }
  const folderKeysRef = { current: keys }, fileContentCacheRef = { current: {} as Record<string, string> }
  let encrypted: Awaited<ReturnType<typeof encryptJson>>
  save.mockImplementation(async (options: { folder: typeof source; file: typeof moved; passphrase: string }) => {
    expect(options.passphrase).toBe(keys.archive)
    encrypted = await encryptJson({ version: 1, exportedAt: at, originNode: 'reader', folder: options.folder, file: options.file }, options.passphrase)
    return 'local-copy'
  })
  const load = vi.fn(async (cid: string, passphrase: string) => {
    expect(cid).toBe('local-copy')
    return decryptJson<FileBundle>(encrypted, passphrase)
  })
  const reader = createFileContentActions({ snapshotRef, folderKeysRef, fileContentCacheRef, fileShareKeysRef: { current: {} },
    fileContentLoadsRef: { current: {} }, loadEncryptedFile: load,
    settingsRef: { current: { nodeId: 'reader', roomId: 'home', identity: null, autoConnect: false,
      profileName: '', avatarFileId: '', avatarUrl: '' } }, setFileContentCache: vi.fn(), setNotice: vi.fn(),
    setSnapshot: vi.fn(), startDownloadProgress: () => 0, startFileLoadProgress: () => '',
    updateDownloadProgress: vi.fn(), finishDownloadProgress: vi.fn(), finishFileLoadProgress: vi.fn(),
    failDownloadProgress: vi.fn(), failFileLoadProgress: vi.fn(),
  })
  const off = registerVaultHost(createWorkspaceVaultHost({ current: { snapshotRef, folderKeysRef, fileContentCacheRef,
    setSnapshot: u => { snapshotRef.current = typeof u === 'function' ? u(snapshotRef.current) : u },
    setFolderKeys: vi.fn(), setFileContentCache: vi.fn(), ensureFileContent: reader.ensureFileContent,
    hasPinnedFileContent: reader.hasPinnedFileContent, roomIds: [], nodeId: 'reader' } }))
  try {
    const vault = createVaultAdapter()
    const remote = projectWorkspace({ ...snapshotRef.current, files: [edited] }, keys)
    await vault.apply(vault.merge(await vault.snapshot(), remote))
    const restored = snapshotRef.current.files[0]
    expect(restored).toMatchObject({ folderId: destination.id, checksum: modified.checksum })
    expect(restored.lastCid).toBeUndefined()
    expect(parts.list(await vault.snapshot())).toEqual([{ id: 'f:' + modified.checksum, size: bytes.length }])
    await parts.write('f:' + modified.checksum, bytes)
    await expect(reader.ensureFileContent(restored)).resolves.toMatchObject({ dataUrl: 'data:text/plain;base64,Qg==' })
    expect(load).toHaveBeenCalledOnce()
  } finally { off() }
})
