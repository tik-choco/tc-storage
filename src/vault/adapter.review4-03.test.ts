import { afterEach, expect, it, vi } from 'vitest'
import { createFileContentActions } from '../app/appFileContentActions.js'
import { decryptJson, encryptJson } from '../crypto/crypto.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { folderFilesForSync } from '../folder/folderSync.js'
import { stampFilePatch } from '../storage/crdt.js'
import { stripFileContent, type FileBundle, type StorageSnapshot } from '../storage/domain.js'
import { applyWorkspace } from './adapter.js'
import { projectWorkspace } from './state.js'

afterEach(() => vi.unstubAllGlobals())

it('publishes a file a destination-folder recipient can decrypt after a metadata-only vault move', async () => {
  vi.stubGlobal('localStorage', { getItem: () => null })
  const base = empty()
  const source = { ...base.folders[0], shareEnabled: false }
  const archive = { ...source, id: 'archive', name: 'Archive', shareEnabled: true }
  const keys = { root: 'source-key', archive: 'destination-key' }
  const original = { ...await file(Uint8Array.of(65)), dataUrl: 'data:text/plain;base64,QQ==', lastCid: 'original-cid', lastShareCid: 'original-share' }
  const bundle: FileBundle = { version: 1, originNode: 'writer', exportedAt: original.updatedAt, folder: source, file: original }
  const blobs = new Map([[original.lastCid, await encryptJson(bundle, keys.root)]])
  const snapshotRef = { current: { ...base, folders: [source, archive], files: [stripFileContent(original)] } as StorageSnapshot }
  const load = (cid: string, key: string) => decryptJson<FileBundle>(blobs.get(cid)!, key)
  const actions = createFileContentActions({
    snapshotRef, folderKeysRef: { current: keys }, fileShareKeysRef: { current: {} },
    fileContentCacheRef: { current: {} }, fileContentLoadsRef: { current: {} },
    settingsRef: { current: { nodeId: 'owner', roomId: 'home', identity: null, autoConnect: false,
      profileName: '', avatarFileId: '', avatarUrl: '' } },
    loadEncryptedFile: load,
    saveEncryptedFile: async options => {
      blobs.set('archive-cid', await encryptJson({ ...bundle, folder: options.folder, file: options.file }, options.passphrase))
      return 'archive-cid'
    },
    setSnapshot: vi.fn(), setNotice: vi.fn(), setFileContentCache: vi.fn(),
    startDownloadProgress: vi.fn(), startFileLoadProgress: vi.fn(), updateDownloadProgress: vi.fn(),
    finishDownloadProgress: vi.fn(), finishFileLoadProgress: vi.fn(), failDownloadProgress: vi.fn(), failFileLoadProgress: vi.fn(),
  })
  await expect(load(original.lastCid, keys.root)).resolves.toEqual(bundle)
  const moved = stampFilePatch(original, { folderId: archive.id, lastCid: undefined },
    '2026-10-13T00:00:00.000Z', 'other')
  // The vault transfers the placement before parts. Publication uses the ordinary cold-cache path.
  snapshotRef.current = applyWorkspace(snapshotRef.current, projectWorkspace({ ...snapshotRef.current, files: [moved] }, keys))
  const [record] = folderFilesForSync(snapshotRef.current, archive.id)
  expect(record.folderId).toBe(archive.id)
  expect(record.lastCid).toBeUndefined()
  expect(record.lastShareCid).toBeUndefined()
  expect(record.fieldVersions).toMatchObject({ lastCid: moved.fieldVersions!.folderId, lastShareCid: moved.fieldVersions!.folderId })
  expect(JSON.stringify(record)).not.toMatch(/original-cid|original-share/)
  const [published] = await actions.ensureFolderFilesStored(archive, [record], keys.archive)
  await expect(load(published.lastCid!, keys.archive)).resolves.toMatchObject({ file: { dataUrl: original.dataUrl } })
})
