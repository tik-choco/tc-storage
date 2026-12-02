import { expect, it, vi } from 'vitest'
import { createFileContentActions } from '../app/appFileContentActions.js'
import { makeFileFromDataUrl, makeFolder, stripFileContent } from '../storage/domain.js'
import { bytesToDataUrl } from '../storage/fileIO.js'
import { sha256Hex } from '../crypto/crypto.js'
import { sourceFromDataUrl, verifySource } from './source.js'

it('decodes unaligned base64 slices without allocating the whole stored body', async () => {
  const bytes = Uint8Array.from({ length: 1003 }, (_, i) => i % 251)
  const dataUrl = bytesToDataUrl(bytes, 'application/octet-stream')
  const file = makeFileFromDataUrl({ folderId: 'root', name: 'data.bin', mimeType: 'application/octet-stream',
    size: bytes.length, checksum: await sha256Hex(bytes), dataUrl, now: '2026-12-02', nodeId: 'node' })
  const src = sourceFromDataUrl(file, dataUrl)
  for (const [from, to] of [[0, 1], [2, 17], [17, 99], [999, 1003]]) {
    expect(await src.slice(from, to).arrayBuffer()).toEqual(bytes.slice(from, to).buffer)
  }
  expect(await verifySource(src)).toBe(true)
})
it('reads verified inline legacy folder content without cache, materialization, proof or snapshot writes', async () => {
  const time = '2026-12-02T00:00:00Z'
  const root = { ...makeFolder({ id: 'root', name: 'Root', parentId: null, color: 'teal', roomId: 'home', now: time, nodeId: 'node' }), lastCid: 'folder-cid' }
  const full = makeFileFromDataUrl({ folderId: root.id, name: 'file.txt', mimeType: 'text/plain', size: 3,
    checksum: await sha256Hex(Uint8Array.of(1, 2, 3)), dataUrl: 'data:text/plain;base64,AQID', now: time, nodeId: 'node' })
  const file = stripFileContent(full)
  const snapshot = { folders: [root], files: [file], originNode: 'node', clock: 1, activity: [] }
  const cache = { current: {} }, proofs = { current: {} }, loads = { current: {} }
  const setSnapshot = vi.fn(), setFileContentCache = vi.fn(), saveEncryptedFile = vi.fn(), loadEscrowContent = vi.fn()
  const reader = createFileContentActions({
    snapshotRef: { current: snapshot }, folderKeysRef: { current: { root: 'key' } }, fileShareKeysRef: { current: {} },
    fileContentCacheRef: cache, fileContentStorageRef: proofs, fileContentLoadsRef: loads,
    settingsRef: { current: { nodeId: 'node', roomId: 'home', autoConnect: false, identity: null, profileName: '', avatarUrl: '', avatarFileId: '' } },
    loadEncryptedFolder: async () => ({ version: 1, folder: root, files: [full], exportedAt: time, originNode: 'node' }),
    saveEncryptedFile, loadEscrowContent, hasEscrowContent: () => true,
    setFileContentCache, setSnapshot, setNotice: vi.fn(), startDownloadProgress: vi.fn(), startFileLoadProgress: vi.fn(),
    updateDownloadProgress: vi.fn(), finishDownloadProgress: vi.fn(), finishFileLoadProgress: vi.fn(), failDownloadProgress: vi.fn(), failFileLoadProgress: vi.fn(),
  })
  const src = await reader.readHandoffSource(file)
  expect(await src.slice(0, 3).arrayBuffer()).toEqual(Uint8Array.of(1, 2, 3).buffer)
  expect(cache.current).toEqual({}); expect(proofs.current).toEqual({}); expect(loads.current).toEqual({})
  for (const effect of [setSnapshot, setFileContentCache, saveEncryptedFile, loadEscrowContent]) expect(effect).not.toHaveBeenCalled()
})

