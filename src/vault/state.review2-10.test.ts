import { expect, it } from 'vitest'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stampFilePatch } from '../storage/crdt.js'
import { mergeVaultStates as merge, projectWorkspace } from '../vault/state.js'
import type { FileRecord } from '../storage/domain.js'

it('merges a reverted checksum in either order without importing a publication', async () => {
  const base = empty(), x = await file(Uint8Array.of(1)), y = await file(Uint8Array.of(2))
  const state = (entry: FileRecord) => projectWorkspace({ ...base, files: [entry] }, {})
  const change = (f: FileRecord, checksum: string, at: string) => stampFilePatch(f, {
    checksum, size: 1, version: f.version + 1, lastCid: undefined,
  }, at, 'editor')

  const edited = change(x, y.checksum, '2026-10-13T00:00:00.000Z')
  const reverted = change(edited, x.checksum, '2026-10-14T00:00:00.000Z')
  // Another device uploads the original bytes while offline from the editing device.
  const published = stampFilePatch(x, { lastCid: 'published-x' }, '2026-10-15T00:00:00.000Z', 'publisher')
  const a = state(published), b = state(edited), c = state(reverted)
  const sequential = merge(merge(a, b), c)
  const batched = merge(a, merge(b, c))
  expect(sequential.files[0].checksum).toBe(x.checksum)
  expect(batched.files[0].checksum).toBe(x.checksum)
  expect(sequential).toEqual(batched)
  expect(sequential.files[0].lastCid).toBeUndefined()
  expect(sequential.files[0].fieldVersions).not.toHaveProperty('lastCid')
})
