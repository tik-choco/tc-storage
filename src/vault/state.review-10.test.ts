import { expect, it } from 'vitest'
import { empty } from '../escrow/contentPackGcHarness.js'
import { compactSnapshotTombstones, makeFolder } from '../storage/domain.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { projectWorkspace } from './state.js'

it('exports only keys needed after a private folder and its tombstone have expired', () => {
  const initial = empty()
  const live = initial.folders[0]
  const old = makeFolder({ id: 'expired', name: 'Old', parentId: null, roomId: 'home',
    color: 'teal', nodeId: 'a', now: '2024-12-01T00:00:00.000Z' })
  const at = '2025-01-01T00:00:00.000Z'
  const expired = stampFolderPatch(old, { deletedAt: at }, at, 'a')
  const compacted = compactSnapshotTombstones({ ...initial, folders: [live, expired] },
    Date.parse('2026-10-12T00:00:00.000Z'))
  expect(compacted.folders.map(f => f.id)).toEqual([live.id])
  // The key map is loaded independently from the compacted workspace on startup.
  const checkpoint = projectWorkspace(compacted, { root: 'test-live', expired: 'test-expired' })
  expect(Object.keys(checkpoint.folderKeys)).toEqual([live.id])
})
