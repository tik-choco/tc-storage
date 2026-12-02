import { afterEach, expect, it, vi } from 'vitest'
import { createFolderSyncActions } from '../app/appFolderSyncActions.js'
import { empty } from '../escrow/contentPackGcHarness.js'
import { sharedFolderSignature, shouldDeferRemoteFolderStateImport } from './folderSync.js'
import { stampFolderPatch } from '../storage/crdt.js'

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

it('announces an already published folder on the next tick and accepts new peer state', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-12T12:00:00.000Z'))
  vi.stubGlobal('window', { setTimeout, clearTimeout })
  const snapshotRef = { current: empty() }
  const folder = stampFolderPatch(snapshotRef.current.folders[0], { name: 'Final draft' },
    '2026-10-12T12:05:00.000Z', 'fast-peer')
  snapshotRef.current.folders = [folder]
  const broadcastShare = vi.fn()
  const timers = { current: {} as Record<string, number> }
  const sync = createFolderSyncActions({
    snapshotRef, folderKeysRef: { current: { root: 'folder-key' } },
    syncTimersRef: timers, syncInFlightRef: { current: new Set() }, syncSignaturesRef: { current: {} },
    folderStateAnnouncementsRef: { current: {} }, hasUntrustedFolderContent: () => false,
    ensureFolderFilesStored: async (_folder, files) => files, saveEncryptedFolder: async () => 'published-cid',
    setSnapshot: change => { snapshotRef.current = typeof change === 'function' ? change(snapshotRef.current) : change },
    setNotice: vi.fn(),
    settingsRef: { current: { roomId: 'app-room', nodeId: 'publisher', autoConnect: true, identity: null,
      profileName: '', avatarUrl: '', avatarFileId: '' } },
    networkRef: { current: { broadcastShare, connect: async () => {}, disconnect: () => {},
      state: { mode: 'mistlib', rooms: ['app-room'], peers: ['peer'], stablePeers: ['peer'],
        peersByRoom: {}, stablePeersByRoom: {}, lastEvent: '', messagesSent: 0, messagesReceived: 0 } } },
  })
  await sync.publishSharedFolder(folder.id)
  const published = snapshotRef.current.folders[0]
  expect(published.lastCid).toBe('published-cid')
  expect(broadcastShare).toHaveBeenCalledWith(expect.objectContaining({
    type: 'folder-share', folderSignature: sharedFolderSignature(snapshotRef.current, folder.id),
  }), 'app-room')
  broadcastShare.mockClear()
  vi.advanceTimersByTime(15_000)
  sync.announceSharedFolders()
  expect({
    announced: broadcastShare.mock.calls.map(([message]) => message.type),
    scheduledRepublish: Object.hasOwn(timers.current, folder.id),
    defersPeerImport: shouldDeferRemoteFolderStateImport({ snapshot: snapshotRef.current, folder: published }),
  }).toEqual({ announced: ['folder-state'], scheduledRepublish: false, defersPeerImport: false })
})
