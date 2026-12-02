import { expect, it } from 'vitest'
import { empty, file, manifest } from '../escrow/contentPackGcHarness.js'
import { encodeCheckpoint, mergeFolderCheckpoint, validateCheckpoint } from '../folder/folderCheckpoint.js'
import { stampFilePatch } from '../storage/crdt.js'
import { stripFileContent, type FileRecord } from '../storage/domain.js'
import { applyWorkspace } from './adapter.js'
import { projectWorkspace } from './state.js'

it('rejects a cached CID published before a replacement, whether the edit arrived locally or by vault', async () => {
  const base = empty()
  const first = stripFileContent(await file(Uint8Array.of(65)))
  const second = await file(Uint8Array.of(66, 67))
  const edited = stampFilePatch(first, { checksum: second.checksum, size: second.size, version: 2, lastCid: undefined, lastShareCid: undefined },
    '2026-10-12T10:00:00.000Z', 'editor')
  const obsolete = stampFilePatch(first, { lastCid: 'A-cid', lastShareCid: 'A-share' }, '2026-10-12T09:00:00.000Z', 'offline-peer')
  async function checkpoint(record: FileRecord) {
    const cp = manifest({ ...base, files: [record] })
    cp.omitted = [{ fileId: record.id, checksum: record.checksum, size: record.size, reason: 'unavailable' }]
    return validateCheckpoint(encodeCheckpoint(cp), 'root', 'folder-key', cp.appRoomId)
  }

  const oldCheckpoint = await checkpoint(obsolete)
  const editor = { ...base, files: [edited] }
  // The same stale checkpoint cannot republish A on the device that made the edit.
  expect(mergeFolderCheckpoint(editor, oldCheckpoint).files[0].lastCid).toBeUndefined()
  const restored = applyWorkspace({ ...base, files: [obsolete] }, projectWorkspace(editor, {}))
  expect(restored.files[0].checksum).toBe(second.checksum)
  expect(restored.files[0].lastCid).toBeUndefined()
  // Folder escrow may merge its cached checkpoint after the workspace vault has restored.
  const result = mergeFolderCheckpoint(restored, oldCheckpoint)
  expect(result.files[0].checksum).toBe(second.checksum)
  expect(result.files[0].lastCid, 'a pre-edit CID for A must not resurface on the record for BC').toBeUndefined()
  expect(result.files[0].lastShareCid).toBeUndefined()
})

it.each(['a', 'z'])('uses the later changed register when a move and a byte edit have equal times (%s)', async node => {
  const base = empty(), initial = await file(Uint8Array.of(1)), replacement = await file(Uint8Array.of(2))
  const at = '2026-10-12T11:00:00.000Z'
  const moved = stampFilePatch(initial, { folderId: 'other' }, at, 'm')
  const edited = stampFilePatch(moved, { checksum: replacement.checksum }, at, node)
  const incoming = projectWorkspace({ ...base, files: [edited] }, {})
  const restored = applyWorkspace({ ...base, files: [initial] }, incoming)
  const expected = { updatedAt: at, nodeId: node === 'z' ? node : 'm' }
  expect(restored.files[0].fieldVersions).toMatchObject({ lastCid: expected, lastShareCid: expected })
  expect(applyWorkspace(restored, incoming).files[0]).toEqual(restored.files[0])
  expect(JSON.stringify(projectWorkspace(restored, {}))).not.toMatch(/lastCid|lastShareCid/)
})
