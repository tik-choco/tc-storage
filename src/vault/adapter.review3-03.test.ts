import { expect, it } from 'vitest'
import { empty, file, manifest } from '../escrow/contentPackGcHarness.js'
import { encodeCheckpoint, mergeFolderCheckpoint, validateCheckpoint } from '../folder/folderCheckpoint.js'
import { stampFilePatch, stampFolderPatch } from '../storage/crdt.js'
import { stripFileContent } from '../storage/domain.js'
import { applyWorkspace } from './adapter.js'
import { projectWorkspace } from './state.js'

it('accepts the matching peer CID after restore invalidates a later publication of obsolete bytes', async () => {
  const base = empty()
  const first = stripFileContent(await file(Uint8Array.of(1)))
  const second = await file(Uint8Array.of(2, 3))
  const edited = stampFilePatch(first, { version: 2, checksum: second.checksum, size: second.size, lastCid: undefined },
    '2026-10-12T10:00:00.000Z', 'editor')
  const available = stampFilePatch(edited, { lastCid: 'cid-of-second-version' }, '2026-10-12T11:00:00.000Z', 'editor')
  // The offline publisher also reaffirmed the same folder at noon. Only the checksum changed on restore.
  const published = stampFilePatch(first, { lastCid: 'cid-of-first-version', folderId: first.folderId },
    '2026-10-12T12:00:00.000Z', 'publisher')
  const local = { ...base, files: [published] }
  const remote = { ...base, files: [available] }

  const applied = applyWorkspace(local, projectWorkspace(remote, {}))
  expect(applied.files[0]).toMatchObject({ checksum: second.checksum, size: second.size })
  expect(applied.files[0].lastCid).toBeUndefined()
  expect(applied.files[0].fieldVersions?.lastCid).toEqual(edited.fieldVersions?.checksum)
  // The shared-folder checkpoint supplies the actual locator for this restored content.
  const cp = manifest(remote)
  cp.omitted = [{ fileId: available.id, checksum: available.checksum, size: available.size, reason: 'unavailable' }]
  const verified = await validateCheckpoint(encodeCheckpoint(cp), 'root', 'shared-folder-key', cp.appRoomId)
  const reunited = mergeFolderCheckpoint(applied, verified)
  expect(reunited.files[0].lastCid).toBe(available.lastCid)
})

it('keeps local publication values and their exact stamps on a rename of the same file', async () => {
  const base = empty()
  const now = '2026-10-12T10:00:00.000Z'
  const folder = stampFolderPatch(base.folders[0], { lastCid: 'folder', lastSavedAt: now }, now, 'local')
  // This older local record carries a CID with no explicit saved-at stamp.
  delete folder.fieldVersions!.lastSavedAt
  const item = stampFilePatch(await file(Uint8Array.of(1)), { lastCid: 'file', lastShareCid: 'share' }, now, 'local')
  const local = { ...base, folders: [folder], files: [item] }
  const renamed = stampFilePatch(item, { name: 'renamed' }, now, 'other')
  const incoming = projectWorkspace({ ...base, folders: [folder], files: [renamed] }, {})
  const result = applyWorkspace(local, incoming)
  const before = result.folders.find(f => f.id === folder.id)!
  expect(before.lastCid).toBe(folder.lastCid)
  expect(before.lastSavedAt).toBe(folder.lastSavedAt)
  expect(before.fieldVersions?.lastCid).toEqual(folder.fieldVersions?.lastCid)
  expect(before.fieldVersions).not.toHaveProperty('lastSavedAt')
  expect(result.files[0]).toMatchObject({ name: 'renamed', lastCid: 'file', lastShareCid: 'share', dataUrl: item.dataUrl })
  for (const field of ['lastCid', 'lastShareCid', 'dataUrl']) {
    expect(result.files[0].fieldVersions?.[field]).toEqual(item.fieldVersions?.[field])
  }
})
