import { afterEach, expect, it, vi } from 'vitest'
import { createFileContentActions } from './appFileContentActions.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stripFileContent } from '../storage/domain.js'
import { rememberRestoredFile } from '../vault/localContent.js'

afterEach(() => vi.unstubAllGlobals())

async function fixture() {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => disk.set(k, v) })
  const bytes = Uint8Array.of(65)
  const record = stripFileContent({ ...await file(bytes), lastCid: 'unavailable-old-cid' })
  const key = 'folder-key'
  const workspace = { ...empty(), files: [record] }
  const folder = workspace.folders[0]
  const bundle = { version: 1 as const, originNode: 'local', exportedAt: record.updatedAt,
    folder, file: { ...record, dataUrl: 'data:text/plain;base64,QQ==' } }
  const stored = new Map<string, typeof bundle>()
  function reader() {
    const cache = { current: {} as Record<string, string> }
    return createFileContentActions({
      snapshotRef: { current: workspace }, folderKeysRef: { current: { root: key } },
      settingsRef: { current: { nodeId: 'local', roomId: 'home', identity: null,
        autoConnect: false, profileName: '', avatarFileId: '', avatarUrl: '' } },
      fileShareKeysRef: { current: {} }, fileContentCacheRef: cache,
      fileContentStorageRef: { current: {} }, fileContentLoadsRef: { current: {} },
      setFileContentCache: update => { cache.current = typeof update === 'function' ? update(cache.current) : update },
      loadEncryptedFile: async cid => {
        const value = stored.get(cid)
        if (!value) throw new Error('CID unavailable')
        return value
      },
      saveEncryptedFile: async ({ file, passphrase }) => {
        expect(passphrase).toBe(key)
        expect(file.dataUrl).toBe(bundle.file.dataUrl)
        stored.set('republished-cid', bundle)
        return 'republished-cid'
      },
      setSnapshot: vi.fn(), setNotice: vi.fn(), startDownloadProgress: vi.fn(), finishDownloadProgress: vi.fn(),
      startFileLoadProgress: vi.fn(), finishFileLoadProgress: vi.fn(), updateDownloadProgress: vi.fn(),
      failDownloadProgress: vi.fn(), failFileLoadProgress: vi.fn(),
    })
  }
  return { stored, bundle, record, folder, key, reader }
}

it('publishes a resolvable CID when sharing a restored folder after a cold reload', async () => {
  const { stored, bundle, record, folder, key, reader } = await fixture()
  stored.set('restored-cid', bundle)
  rememberRestoredFile(record, key, 'restored-cid')
  expect((await reader().ensureFileContent(record)).dataUrl).toBe(bundle.file.dataUrl)
  const coldReader = reader()
  expect(coldReader.hasUntrustedFolderContent(folder.id)).toBe(true)
  const [published] = await coldReader.ensureFolderFilesStored(folder, [record], key)
  expect(published.lastCid).toBe('republished-cid')
  expect(stored.has(published.lastCid!), 'the recipient only receives the published CID').toBe(true)
})

it('re-adds cached bytes if the CID verified by an earlier read is evicted', async () => {
  const { stored, bundle, record, folder, key, reader } = await fixture()
  const actions = reader()
  stored.set(record.lastCid!, bundle)
  await actions.ensureFileContent(record)
  stored.delete(record.lastCid!)
  const [published] = await actions.ensureFolderFilesStored(folder, [record], key)
  expect(published.lastCid).toBe('republished-cid')
  expect(stored.has(published.lastCid!)).toBe(true)
})
