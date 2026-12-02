import { expect, it } from 'vitest'
import { empty } from '../escrow/contentPackGcHarness.js'
import { mergeSnapshots, stampFolderPatch } from '../storage/crdt.js'
import type { FolderRecord } from '../storage/domain.js'

// The v1 mergeFolder name register in 11ff8d7 compares the timestamp, then
// nodeId.localeCompare(). Fix the locale so the regression is portable.
function v1Name(local: FolderRecord, incoming: FolderRecord): FolderRecord {
  const a = local.fieldVersions!.name, b = incoming.fieldVersions!.name
  const newer = b.updatedAt.localeCompare(a.updatedAt, 'en') || b.nodeId.localeCompare(a.nodeId, 'en')
  return newer > 0 ? incoming : local
}

it('converges with a v1 peer after exchanging same-millisecond edits twice', () => {
  const base = empty(), at = '2026-10-13T00:00:00.000Z'
  const modernDid = 'did:key:z6MkubEUdsTq9A5Jpv8MYdRZ9fcs7HpFF3kWXg8VW1EzYA1w'
  const legacyDid = 'did:key:z6MkuRq2QR2JwchMbC3Z5F8qMpKFvKkSvfhnTfKVSZyx44ka'
  let modern = stampFolderPatch(base.folders[0], { name: 'Modern rename' }, at, modernDid)
  let legacy = stampFolderPatch(base.folders[0], { name: 'Legacy rename' }, at, legacyDid)
  for (let exchange = 0; exchange < 2; exchange++) {
    const fromModern = modern, fromLegacy = legacy
    modern = mergeSnapshots({ ...base, folders: [modern] }, { ...base, folders: [fromLegacy] }).folders[0]
    legacy = v1Name(legacy, fromModern)
  }
  expect(modern.name).toBe(legacy.name)
})
