import { expect, it, vi } from 'vitest'
import { createWorkspaceVaultHost } from './useWorkspaceVault.js'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { fileContentIdentity, stripFileContent } from '../storage/domain.js'
import { registerVaultHost } from '../vault/host.js'
import { parts } from '../vault/parts.js'

it('recognizes locally cached note-inbox bytes before fetching a vault attachment', async () => {
  const note = stripFileContent(await file(Uint8Array.of(65)))
  // appNoteDocInbox writes the body under the file ID and strips the in-record data URL.
  const cache = { [fileContentIdentity(note)]: 'data:text/markdown;base64,Qg==', [note.id]: 'data:text/markdown;base64,QQ==' }
  const ensureFileContent = vi.fn()
  const off = registerVaultHost(createWorkspaceVaultHost({ current: {
    snapshotRef: { current: { ...empty(), files: [note] } }, folderKeysRef: { current: {} },
    setFolderKeys: vi.fn(), setSnapshot: vi.fn(), fileContentCacheRef: { current: cache },
    setFileContentCache: vi.fn(), hasPinnedFileContent: async () => false, ensureFileContent, roomIds: [], nodeId: 'local' } }))
  try {
    expect(await parts.has('f:' + note.checksum)).toBe(true)
    delete cache[note.id]
    expect(await parts.has('f:' + note.checksum)).toBe(false)
    expect(ensureFileContent).not.toHaveBeenCalled()
  } finally { off() }
})
