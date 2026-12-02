import { afterEach, expect, it, vi } from 'vitest'
import { remoteFileSnapshot, remoteFolderSnapshot } from '../app/appHelpers.js'
import { folderKeyUpdatesForBundle } from '../app/appUtils.js'
import { decryptJson, encryptJson } from './crypto.js'
import { ensureFolderKeys, loadFolderKeys, saveFolderKeys } from './folderKeys.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { mergeSnapshots } from '../storage/crdt.js'
import { loadStoredSnapshot, persistSnapshot } from '../storage/localSnapshot.js'

afterEach(() => vi.unstubAllGlobals())

it('reopens an approved folder after previously receiving one of its files, with the vault off', async () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => disk.set(k, v),
  })
  const folder = empty().folders[0]
  const common = { version: 1 as const, originNode: 'owner', exportedAt: folder.updatedAt, folder }
  const message = { from: 'owner', roomId: folder.sharedRoomId, clock: 1,
    sentAt: folder.updatedAt, receivedAt: folder.updatedAt }

  // An individual file share carries its containing folder's metadata and a separate file key.
  const single = { ...common, file: await file(Uint8Array.of(65)) }
  const received = remoteFileSnapshot(single, { ...message, type: 'file-share', cid: 'single-file' })
  const placeholder = ensureFolderKeys(received.folders, {})
  expect(saveFolderKeys(placeholder, received.folders.map(f => f.id))).toBe(true)

  // The owner has used the same folder key all along. This is the recipient's first folder grant.
  const ownerKey = 'original-key-of-the-owner'
  const bundle = { ...common, files: [single.file] }
  const cipher = await encryptJson(bundle, ownerKey)
  const opened = await decryptJson<typeof bundle>(cipher, ownerKey)
  const granted = { ...placeholder, ...folderKeyUpdatesForBundle(opened, ownerKey) }
  const snapshot = mergeSnapshots(received, remoteFolderSnapshot(opened,
    { ...message, type: 'folder-share', cid: 'approved-folder' }))
  expect(persistSnapshot(snapshot)).toBe(true)
  expect(saveFolderKeys(granted, snapshot.folders.map(f => f.id))).toBe(true)
  expect(granted[folder.id]).toBe(ownerKey)

  const restarted = loadStoredSnapshot('recipient')
  expect(restarted.snapshot.folders[0].lastCid).toBe('approved-folder')
  const keys = ensureFolderKeys(restarted.snapshot.folders, loadFolderKeys())
  await expect(decryptJson(cipher, keys[folder.id])).resolves.toEqual(opened)
})
