import { afterEach, expect, it, vi } from 'vitest'
import { deriveEscrowKeys } from '@tik-choco/mistvault'
import { createShareImportActions } from './appShareImportActions.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { APP, folderInput } from '../folder/folderCheckpoint.js'
import { foldersForSync } from '../folder/folderSync.js'
import { stampFolderPatch } from '../storage/crdt.js'
import { applyWorkspace } from '../vault/adapter.js'
import { projectWorkspace } from '../vault/state.js'
import { loadEncryptedFolderFromMist } from '../storage/mistStorage.js'

vi.mock('../storage/mistStorage.js', async original => ({
  ...await original<object>(), loadEncryptedFolderFromMist: vi.fn(),
}))
afterEach(() => vi.restoreAllMocks())

it.each(['automatic', 'manual'] as const)('keeps an existing inner backup slot on %s outer share import', async (mode) => {
  const base = empty(), outer = base.folders[0]
  const at = '2026-10-13T00:00:00.000Z'
  const inner = { ...outer, id: 'inner', name: 'Inner', shareEnabled: false }
  const outerKey = 'outer-folder-key'
  const child = { ...inner, id: 'child', name: 'Child', parentId: outer.id }
  const keys = { current: { root: 'old-outer-key', inner: 'independent-inner-key', child: 'local-child-key' } as Record<string, string> }
  const slot = async () => (await deriveEscrowKeys(APP, folderInput(inner.id, keys.current.inner))).slot
  const originalSlot = await slot()
  const shared = stampFolderPatch(inner, { shareEnabled: true, sharedRoomId: 'inner-room' }, at, 'owner')
  const moved = stampFolderPatch(inner, { parentId: outer.id }, at, 'mover')
  const snapshotRef = { current: applyWorkspace({ ...base, folders: [outer, shared, child] },
    projectWorkspace({ ...base, folders: [outer, moved, child] }, keys.current)) }
  const exported = foldersForSync(snapshotRef.current, outer.id)
  expect(exported.find(f => f.id === inner.id)).toMatchObject({ shareEnabled: true, parentId: outer.id })
  vi.mocked(loadEncryptedFolderFromMist).mockResolvedValue({
    version: 1, folder: outer,
    folders: mode === 'manual' ? exported.map(f => f.id === inner.id
      ? stampFolderPatch(f, { shareEnabled: false }, '2026-10-12T00:00:00.000Z', 'publisher') : f) : exported,
    files: [], exportedAt: at, originNode: 'publisher',
  })
  const actions = createShareImportActions({
    snapshotRef, setSnapshot: u => { snapshotRef.current = typeof u === 'function' ? u(snapshotRef.current) : u },
    setFolderKeys: u => { keys.current = typeof u === 'function' ? u(keys.current) : u },
    autoImportCidsRef: { current: new Set() }, autoImportInFlightRef: { current: new Set() },
    clearFolderSyncTimer: vi.fn(), importKeys: { 'outer-update': outerKey }, materializeFolderBundleFiles: async bundle => bundle,
    pendingSharesRef: { current: [] }, rememberFolderPeer: vi.fn(), setBusy: vi.fn(),
    setCurrentFolderId: vi.fn(), setDetailFileId: vi.fn(), setFileContentCache: vi.fn(), setFileShareKeys: vi.fn(),
    setImportKeys: vi.fn(), setNotice: vi.fn(), setPendingShares: vi.fn(), setShareImportProgress: vi.fn(),
    syncSignaturesRef: { current: {} }, settingsRef: { current: { nodeId: 'owner', roomId: 'app-room',
      identity: null, autoConnect: true, profileName: '', avatarFileId: '', avatarUrl: '' } },
  })
  const share = { type: 'folder-share' as const, from: 'publisher', clock: 2, roomId: 'app-room',
    folderId: outer.id, receivedAt: at, sentAt: at, cid: 'outer-update' }
  if (mode === 'manual') await actions.importShare(share)
  else await actions.autoImportFolderShare(share, outerKey)
  expect(snapshotRef.current.folders.find(f => f.id === outer.id)?.lastCid).toBe('outer-update')
  expect(snapshotRef.current.folders.find(f => f.id === inner.id)?.shareEnabled).toBe(true)
  expect(keys.current.root).toBe(outerKey)
  expect(keys.current.child).toBe(outerKey)
  expect(await slot(), 'the inner controller must still address its previously acknowledged backup').toBe(originalSlot)
})
