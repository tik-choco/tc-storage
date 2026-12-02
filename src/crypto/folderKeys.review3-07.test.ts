import { afterEach, expect, it, vi } from 'vitest'
import { folderKeyUpdatesForBundle } from '../app/appUtils.js'
import { decryptJson, encryptJson } from '../crypto/crypto.js'
import { ensureFolderKeys, loadFolderKeys, saveFolderKeys } from './folderKeys.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { persistSnapshot, loadStoredSnapshot } from '../storage/localSnapshot.js'

afterEach(() => vi.unstubAllGlobals())

it('persists an approved key when its folder arrives on a later render', async () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v) } })
  const existing = empty()
  expect(persistSnapshot(existing)).toBe(true)
  expect(loadStoredSnapshot('recipient').loadedFromStorage).toBe(true)
  const initial = { root: 'my-key' }
  const imported = { ...existing.folders[0], id: 'approved-folder' }
  const bundle = { version: 1 as const, exportedAt: imported.updatedAt, originNode: 'owner', folder: imported, files: [] }
  const key = 'granted-folder-key'
  const encrypted = await encryptJson(bundle, key)
  const oldIds = new Set(existing.folders.map(f => f.id))
  expect(saveFolderKeys(initial, oldIds)).toBe(true)

  // The access grant arrives before the asynchronous bundle download completes.
  const granted: Record<string, string> = { ...initial, [imported.id]: key }
  expect(saveFolderKeys(granted, oldIds)).toBe(true)
  // The share import installs the record and merges the same key again.
  const opened = await decryptJson<typeof bundle>(encrypted, granted[imported.id])
  const importedKeys = { ...granted, ...folderKeyUpdatesForBundle(opened, key) }
  const snapshot = { ...existing, folders: [...existing.folders, opened.folder] }
  expect(persistSnapshot(snapshot)).toBe(true)
  expect(saveFolderKeys(importedKeys, snapshot.folders.map(f => f.id))).toBe(true)

  const reloaded = loadStoredSnapshot('recipient').snapshot
  expect(reloaded.folders.map(f => f.id)).toContain(imported.id)
  const keysAfterStartup = ensureFolderKeys(reloaded.folders, loadFolderKeys())
  await expect(decryptJson(encrypted, keysAfterStartup[imported.id])).resolves.toEqual(bundle)
})
