import { expect, it } from 'vitest'
import { decryptJson, encryptJson } from '../crypto/crypto.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { mergeVaultStates, projectWorkspace } from '../vault/state.js'

it('keeps the working key when a keyless checkpoint restamps the exact same immutable folder CID', async () => {
  const base = empty(), passphrase = 'working-folder-key'
  const body = await encryptJson({ name: 'backed up' }, passphrase)
  const published = stampFolderPatch(base.folders[0], { lastCid: 'same-bundle' }, '2026-10-13T00:00:00.000Z', 'a')
  const restamped = stampFolderPatch(published, { lastCid: published.lastCid }, '2026-10-14T00:00:00.000Z', 'b')
  const local = projectWorkspace({ ...base, folders: [published] }, { root: passphrase })
  const remote = projectWorkspace({ ...base, folders: [restamped] }, {})
  const result = mergeVaultStates(local, remote)
  await expect(decryptJson(body, local.folderKeys.root)).resolves.toEqual({ name: 'backed up' })
  expect(result.folders[0].lastCid).toBeUndefined()
  expect(mergeVaultStates(remote, local)).toEqual(result)
  await expect(decryptJson(body, result.folderKeys.root ?? 'missing-key')).resolves.toEqual({ name: 'backed up' })
})
