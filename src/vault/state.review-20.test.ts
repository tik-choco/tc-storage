import { expect, it } from 'vitest'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { mergeVaultStates, parseVaultState, projectWorkspace } from './state.js'
import { parts } from './parts.js'

it('keeps an offline file and its attachment reference when the containing folder is deleted', async () => {
  const base = empty()
  const parent = { ...base.folders[0], shareEnabled: false }
  const at = '2026-10-13T00:00:00.000Z'
  const a = parseVaultState(projectWorkspace({ ...base, folders: [
    stampFolderPatch(parent, { deletedAt: at }, at, 'a'),
  ] }, {}))
  const child = await file(Uint8Array.of(65))
  const b = parseVaultState(projectWorkspace({ ...base, folders: [parent], files: [child] }, {}))
  const result = mergeVaultStates(a, b)
  expect(result.files).toEqual(b.files)
  expect(result.folders[0].deletedAt).toBe(at)
  expect(parts.list(result)).toEqual([{ id: 'f:' + child.checksum, size: child.size }])
  expect(mergeVaultStates(b, a)).toEqual(result)
  expect(mergeVaultStates(result, b)).toEqual(result)
})
