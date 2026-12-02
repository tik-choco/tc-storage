import { afterEach, expect, it, vi } from 'vitest'
import { createFileContentActions } from './appFileContentActions.js'
import { createWorkspaceVaultHost } from './useWorkspaceVault.js'
import { encryptJson } from '../crypto/crypto.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stripFileContent } from '../storage/domain.js'
import { registerVaultHost } from '../vault/host.js'
import { parts } from '../vault/parts.js'

const native = vi.hoisted(() => ({
  init_with_config: vi.fn(() => true), get_config: () => '{}', set_config: () => true,
  storage_is_pinned: vi.fn(), storage_get: vi.fn(),
}))
vi.mock('../vendor/mistlib-wasm/mistlib_wasm.js', () => ({ default: async () => {}, ...native }))
afterEach(() => vi.unstubAllGlobals())

it('reports missing local bytes without fetching an absent chunk of a registered pin', async () => {
  vi.stubGlobal('navigator', { storage: { getDirectory: vi.fn() } })
  vi.stubGlobal('localStorage', { getItem: () => null })
  const base = empty()
  const item = stripFileContent({ ...await file(Uint8Array.of(65)), lastCid: 'pinned-root' })
  const key = 'folder-key'
  const body = { version: 1, folder: base.folders[0], originNode: 'writer', exportedAt: item.updatedAt,
    file: { ...item, dataUrl: 'data:text/plain;base64,QQ==' } }
  const cipher = new TextEncoder().encode(JSON.stringify(await encryptJson(body, key)))
  // Mist's pin registry records chunk IDs from a manifest. A registered ID need not
  // have its payload on disk. storage_get falls back to a peer on a missing block.
  const fetchMissingBlock = vi.fn(async () => cipher)
  native.storage_is_pinned.mockImplementation(async cid => cid === item.lastCid)
  native.storage_get.mockImplementation(async cid => {
    if (cid !== item.lastCid) throw new Error('unknown manifest')
    return fetchMissingBlock()
  })
  const snapshotRef = { current: { ...base, files: [item] } }
  const folderKeysRef = { current: { root: key } }
  const fileContentCacheRef = { current: {} }
  const reader = createFileContentActions({ snapshotRef, folderKeysRef, fileContentCacheRef,
    fileShareKeysRef: { current: {} }, fileContentLoadsRef: { current: {} },
    settingsRef: { current: { nodeId: 'local', roomId: 'home', identity: null, autoConnect: false,
      profileName: '', avatarFileId: '', avatarUrl: '' } },
    setFileContentCache: vi.fn(), setNotice: vi.fn(), setSnapshot: vi.fn(), startDownloadProgress: vi.fn(),
    startFileLoadProgress: vi.fn(), updateDownloadProgress: vi.fn(), finishDownloadProgress: vi.fn(),
    finishFileLoadProgress: vi.fn(), failDownloadProgress: vi.fn(), failFileLoadProgress: vi.fn(),
  })
  const off = registerVaultHost(createWorkspaceVaultHost({ current: {
    snapshotRef, folderKeysRef, fileContentCacheRef, setFileContentCache: vi.fn(), setSnapshot: vi.fn(),
    setFolderKeys: vi.fn(), ensureFileContent: reader.ensureFileContent, hasPinnedFileContent: reader.hasPinnedFileContent,
    nodeId: 'local', roomIds: [],
  } }))
  try {
    const has = await parts.has('f:' + item.checksum)
    expect({ has, peerReads: fetchMissingBlock.mock.calls.length }).toEqual({ has: false, peerReads: 0 })
    expect(native.storage_get).not.toHaveBeenCalled()
  } finally { off() }
})
