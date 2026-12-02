import { expect, it } from 'vitest'
import { empty, file, manifest } from '../escrow/contentPackGcHarness.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { encodeCheckpoint, projectFolder, validateCheckpoint } from './folderCheckpoint.js'
import { mergeVaultStates, projectWorkspace } from '../vault/state.js'

it('covers a concurrently moved and shared subtree in the outer checkpoint in either merge order', async () => {
  const base = empty(), outer = base.folders[0]
  const inner = { ...outer, id: 'inner', name: 'Inner', shareEnabled: false }
  const at = '2026-10-13T00:00:00.000Z'
  const moved = { ...base, folders: [outer, stampFolderPatch(inner, { parentId: outer.id }, at, 'mover')] }
  const shared = { ...base, folders: [outer, stampFolderPatch(inner, { shareEnabled: true }, at, 'owner')] }
  expect(() => projectFolder(moved, outer.id)).not.toThrow()
  expect(() => projectFolder(shared, outer.id)).not.toThrow()
  expect(() => projectFolder(shared, inner.id)).not.toThrow()

  const child = { ...await file(new Uint8Array()), folderId: inner.id }
  const a = projectWorkspace(moved, {}), b = projectWorkspace(shared, {})
  for (const merged of [mergeVaultStates(a, b), mergeVaultStates(b, a)]) {
    const checkpoint = manifest({ ...base, ...merged, files: [child] })
    checkpoint.contents.push({ fileId: child.id, checksum: child.checksum, size: 0, segments: [] })
    const restored = await validateCheckpoint(encodeCheckpoint(checkpoint), outer.id, 'secret', 'app-room')
    expect(restored.snapshot.folders.find(f => f.id === inner.id)).toMatchObject({
      parentId: outer.id, shareEnabled: true, fieldVersions: { shareEnabled: { nodeId: 'owner' } },
    })
    expect(restored.snapshot.files[0].folderId).toBe(inner.id)
  }
})
