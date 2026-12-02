import { expect, it } from 'vitest'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stampFilePatch, stampFolderPatch } from '../storage/crdt.js'
import { mergeVaultStates as merge, projectWorkspace } from '../vault/state.js'
import { parts } from '../vault/parts.js'

it('keeps a file moved out before its source was deleted regardless of checkpoint delivery order', async () => {
  const base = empty()
  const source = { ...base.folders[0], shareEnabled: false }
  const destination = { ...source, id: 'archive' }
  const folders = [source, destination]
  const item = await file(Uint8Array.of(42))
  const created = projectWorkspace({ ...base, folders, files: [item] }, {})
  const movedAt = '2026-10-13T00:00:00.000Z'
  const moved = projectWorkspace({ ...base, folders, files: [
    stampFilePatch(item, { folderId: destination.id, deletedAt: undefined, lastCid: undefined }, movedAt, 'editor'),
  ] }, {})
  // The offline device deleted an empty folder. It has never seen the file.
  const deletedAt = '2026-10-14T00:00:00.000Z'
  const removed = projectWorkspace({ ...base, folders: [
    stampFolderPatch(source, { deletedAt }, deletedAt, 'offline'), destination,
  ] }, {})

  const direct = merge(removed, merge(created, moved))
  const delayedMove = merge(merge(removed, created), moved)
  expect(direct.files[0].folderId).toBe(destination.id)
  expect(parts.list(direct)).toHaveLength(1)
  expect(parts.list(delayedMove)).toEqual(parts.list(direct))
})
