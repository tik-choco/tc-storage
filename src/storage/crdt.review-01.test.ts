import { expect, it } from 'vitest'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { mergeSnapshots, stampFilePatch } from './crdt.js'

it('recognizes an unstamped legacy scope exit after its first merge and replay', async () => {
  const base = empty()
  const original = await file(Uint8Array.of(1))
  const at = '2026-10-13T00:00:00.000Z'
  const exit = { ...original, folderId: 'old', deletedAt: at, updatedAt: at, fieldVersions: undefined }
  const placed = stampFilePatch(original, { folderId: original.folderId }, '2026-10-14T00:00:00.000Z', 'a')
  const moved = { ...base, files: [placed], scopeTombstones: [{ scopeId: 'old', folders: [], files: [exit] }] }
  const oldPeer = { ...base, files: [exit] }

  const first = mergeSnapshots(moved, oldPeer)
  expect(first.files[0].deletedAt).toBeUndefined()
  expect(first.files[0].folderId).toBe(placed.folderId)
  expect(mergeSnapshots(oldPeer, first).files[0].deletedAt).toBeUndefined()
})
