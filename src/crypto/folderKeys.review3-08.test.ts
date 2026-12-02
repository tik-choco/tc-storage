import { afterEach, expect, it, vi } from 'vitest'
import { decryptJson, encryptJson } from '../crypto/crypto.js'
import { ensureFolderKeys, loadFolderKeys, saveFolderKeys } from './folderKeys.js'
import { empty } from '../escrow/contentPackGcHarness.js'

afterEach(() => vi.unstubAllGlobals())

it('can persist a new folder key beside a malformed entry the ordinary key loader already tolerates', async () => {
  const store = 'tc-storage-folder-keys-v1'
  const disk = new Map([[store, JSON.stringify({ root: 'working-key', obsolete: null })]])
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => { disk.set(k, v) } })
  const initial = loadFolderKeys()
  expect(initial).toEqual({ root: 'working-key' })
  const root = empty().folders[0]
  const folders = [root, { ...root, id: 'new-folder', shareEnabled: false }]
  const current = ensureFolderKeys(folders, initial)
  const encrypted = await encryptJson({ name: 'new document' }, current['new-folder'])
  // The normal app effect catches persistence failures and leaves the running workspace usable.
  // Repeat the effect to cover a retry before the user closes the tab.
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(saveFolderKeys(current, folders.map(f => f.id))).toBe(true)
  }
  const reloaded = loadFolderKeys()
  expect(reloaded.root).toBe(initial.root)
  const restarted = ensureFolderKeys(folders, reloaded)
  await expect(decryptJson(encrypted, restarted['new-folder'])).resolves.toEqual({ name: 'new document' })
})
