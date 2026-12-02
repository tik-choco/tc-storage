import { expect, it } from 'vitest'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { parseVaultState, projectWorkspace } from './state.js'

it('preserves an orphan and its original field stamps through parsing', async () => {
  const state = projectWorkspace({ ...empty(), files: [await file(Uint8Array.of(1))] }, {})
  expect(parseVaultState(state).files[0].folderId).toBe(state.folders[0].id)
  const incomplete = { ...state, folders: [] }
  const repaired = parseVaultState(incomplete)
  expect(repaired.files).toHaveLength(1)
  expect(repaired.files[0]).toEqual(state.files[0])
  expect(parseVaultState(repaired)).toEqual(repaired)
})
