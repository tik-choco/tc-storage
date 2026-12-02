import { expect, it } from 'vitest'
import { empty } from '../escrow/contentPackGcHarness.js'
import { mergeFolders, stampFolderPatch } from '../storage/crdt.js'
import { childFolders } from '../storage/domain.js'
import { applyWorkspace } from './adapter.js'
import { mergeVaultStates, parseVaultState, projectWorkspace } from './state.js'

it('keeps a reachable root when opposing folder moves straddle the restore snapshot', () => {
  const base = empty()
  const a = { ...base.folders[0], id: 'a', name: 'A' }
  const b = { ...base.folders[0], id: 'b', name: 'B' }
  const at = '2026-10-13T00:00:00.000Z'
  const captured = projectWorkspace({ ...base, folders: [a, b] }, {})
  const incoming = projectWorkspace({ ...base, folders: [
    stampFolderPatch(a, { parentId: b.id }, at, 'remote'), b,
  ] }, {})
  const next = mergeVaultStates(captured, incoming)
  const edited = stampFolderPatch(b, { parentId: a.id }, at, 'local')
  const result = applyWorkspace({ ...base, folders: [a, edited] }, next)
  const expected = mergeFolders([incoming.folders.find(f => f.id === a.id)!, edited], [])
  expect(result.folders.map(f => [f.id, f.parentId])).toEqual(expected.map(f => [f.id, f.parentId]))
  expect(childFolders(result, null)).toHaveLength(1)
  const snapshot = projectWorkspace(result, {})
  expect(snapshot.folders).toEqual(projectWorkspace({ ...base, folders: expected }, {}).folders)
  expect(parseVaultState(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
  expect(mergeVaultStates(snapshot, snapshot)).toEqual(snapshot)
})
