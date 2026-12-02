import { expect, it, vi } from 'vitest'
import { empty } from '../escrow/contentPackGcHarness.js'
import { mergeSnapshots, stampFolderPatch } from './crdt.js'
import { mergeVaultStates, projectWorkspace } from '../vault/state.js'

it('elects the same edit on devices using English and Czech default collation', () => {
  const base = empty()
  const at = '2026-10-13T00:00:00.000Z'
  const rename = (name: string, nodeId: string) => projectWorkspace({ ...base, folders: [
    stampFolderPatch(base.folders[0], { name }, at, nodeId),
  ] }, {})
  const a = rename('first edit', 'node-ch1234')
  const b = rename('second edit', 'node-d56789')
  function onDevice(locale: string, local: typeof a, remote: typeof b) {
    const collator = new Intl.Collator(locale)
    const compare = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other) {
      return collator.compare(String(this), other)
    })
    try { return mergeVaultStates(local, remote).folders[0].name } finally { compare.mockRestore() }
  }
  expect(onDevice('en', a, b)).toBe(onDevice('cs', b, a))
})

it('orders replicated records, scope histories and activity with fixed English collation', () => {
  const base = empty()
  const values = ['ch', 'Ch', 'd']
  const folders = values.map(name => ({ ...base.folders[0], id: name, name }))
  const scopeTombstones = values.map(scopeId => ({ scopeId, folders: [], files: [] }))
  const at = '2026-10-13T00:00:00.000Z'
  const activity = values.map(id => ({ id, actorNodeId: 'node', action: 'rename', detail: id, at }))
  const input = { ...base, folders, scopeTombstones, activity }
  const collator = new Intl.Collator('cs')
  const comparison = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, other) {
    return collator.compare(String(this), other)
  })
  try {
    const result = mergeSnapshots(input, input)
    expect(result.folders.map(f => f.id)).toEqual(['ch', 'Ch', 'd'])
    expect(result.activity.map(a => a.id)).toEqual(['ch', 'Ch', 'd'])
    expect(result.scopeTombstones?.map(s => s.scopeId)).toEqual(['ch', 'Ch', 'd'])
  } finally { comparison.mockRestore() }
})
