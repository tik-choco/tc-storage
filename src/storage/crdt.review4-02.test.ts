import { expect, it } from 'vitest'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { folderFilesForSync } from '../folder/folderSync.js'
import { mergeSnapshots, normalizeFileVersions, stampFilePatch } from './crdt.js'
import { stripFileContent, type FileRecord } from './domain.js'

// The committed client's stampFilePatch assigns the supplied wall time to every touched field.
function legacyEdit(current: FileRecord, revision: FileRecord, at: string, nodeId: string) {
  const patch = { checksum: revision.checksum, size: revision.size, version: current.version + 1 }
  const fieldVersions = { ...normalizeFileVersions(current).fieldVersions }
  for (const field of Object.keys(patch)) fieldVersions[field] = { updatedAt: at, nodeId }
  return { ...current, ...patch, fieldVersions, updatedAt: at }
}

it('keeps the legacy peer’s subsequent content edit when the first editor has corrected its clock', async () => {
  const workspace = empty()
  const original = await file(Uint8Array.of(1))
  const draft = await file(Uint8Array.of(2, 2))
  const final = await file(Uint8Array.of(3, 3, 3))
  const fast = legacyEdit(original, original, '2026-10-12T10:05:00.000Z', 'author')
  const at = '2026-10-12T10:00:00.000Z'
  const later = '2026-10-12T10:01:00.000Z'

  function exchange(first: FileRecord) {
    const author = { ...workspace, files: [first] }
    // A newly joined member edits the version it just received, then the peers exchange snapshots.
    const [received] = folderFilesForSync(author, 'root').map(stripFileContent)
    expect(received.checksum).toBe(draft.checksum)
    const member = { ...workspace, files: [legacyEdit(received, final, later, 'member')] }
    const onAuthor = mergeSnapshots(author, { ...member, files: folderFilesForSync(member, 'root') })
    const onMember = mergeSnapshots(member, { ...onAuthor, files: folderFilesForSync(onAuthor, 'root') })
    return [onAuthor.files[0].checksum, onMember.files[0].checksum]
  }

  const expected = [final.checksum, final.checksum]
  expect(exchange(legacyEdit(fast, draft, at, 'author'))).toEqual(expected)
  const modern = stampFilePatch(fast, { checksum: draft.checksum, size: draft.size, version: fast.version + 1 }, at, 'author')
  expect(exchange(modern)).toEqual(expected)
})
