import { expect, it } from 'vitest'
import { sha256 } from '@tik-choco/mistvault'
import { empty } from '../escrow/contentPackGcHarness.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { makeFileFromDataUrl } from '../storage/domain.js'
import { applyWorkspace } from '../vault/adapter.js'
import { mergeVaultStates, projectWorkspace } from '../vault/state.js'

it('preserves a file created locally after snapshot when restoring a deletion of its parent', async () => {
  const base = empty()
  const captured = projectWorkspace(base, {})
  const deletedAt = '2026-10-13T00:00:00.000Z'
  const remote = projectWorkspace({ ...base, folders: [
    stampFolderPatch(base.folders[0], { deletedAt }, deletedAt, 'remote'),
  ] }, {})
  const next = mergeVaultStates(captured, remote)
  const createdAt = '2026-10-14T00:00:00.000Z'
  const item = makeFileFromDataUrl({ id: 'new-file', name: 'New file', folderId: base.folders[0].id, now: createdAt,
    nodeId: 'editor', checksum: await sha256(Uint8Array.of(65)), size: 1, mimeType: 'text/plain', dataUrl: 'data:text/plain;base64,QQ==' })
  const current = { ...base, files: [item] }
  const applied = applyWorkspace(current, next)
  expect(applied.files.find(f => f.id === item.id)?.deletedAt).toBeUndefined()
  expect(applied.files.filter(f => !f.deletedAt)).toHaveLength(1)
})
