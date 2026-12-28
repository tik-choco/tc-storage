import { AsyncLocalStorage } from 'node:async_hooks'
import type { FolderAccessRequest, Notice, PendingShare } from '../src/app/appTypes.js'
import { createAccessActions, type HandledAccessRequest, type RequestKeyEntry } from '../src/app/appAccessActions.js'
import { createDidIdentity, didIdentityMirrorKey, type DidIdentity } from '../src/crypto/didIdentity.js'
import { folderKeyHash } from '../src/crypto/folderKeyProof.js'
import { loadFolderAccessGrants } from '../src/folder/folderAccessGrants.js'
import { createHybridAccessPeers } from '../src/folder/hybridAccessPeers.js'
import * as currentEnvelope from '../src/p2p/p2pEnvelope.js'
import type { BroadcastSharePayload, ShareEnvelope } from '../src/p2p/p2pTypes.js'
import { createInitialSnapshot, makeFolder } from '../src/storage/domain.js'
import { applyStateUpdate, networkStub, settingsStub } from './accessApprovalHelpers.js'
import { createAccessActions as createLegacyAccessActions, type RequestKeyEntry as LegacyRequestKeyEntry } from './fixtures/access-p256/appAccessActions.js'
import * as legacyEnvelope from './fixtures/access-p256/p2pEnvelope.js'

// Runs the real access actions of both sides, the current ones or the copies of the last
// P-256-only version, with real signatures over a wire the test controls. Every peer has its own
// localStorage, also inside the asynchronous parts of the code under test.
const storages = new AsyncLocalStorage<Map<string, string>>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => storages.getStore()?.get(key) ?? null,
    setItem: (key: string, value: string) => { storages.getStore()?.set(key, value) },
    removeItem: (key: string) => { storages.getStore()?.delete(key) },
  },
})

export const roomId = 'tc-storage-main'
export const folderId = 'folder-shared'
export const folderKey = 'dummy-folder-key'

export type PeerVersion = 'current' | 'p256'
/** Survives a restart or an update of the app, like the data in a real browser. */
export type PeerData = { identity: DidIdentity; storage: Map<string, string>; folderKeys: Record<string, string> }

export async function newPeerData(folderKeys: Record<string, string> = {}): Promise<PeerData> {
  const identity = await createDidIdentity()
  return { identity, storage: new Map([[didIdentityMirrorKey, JSON.stringify(identity)]]), folderKeys }
}

export async function signAs(data: PeerData, envelope: ShareEnvelope): Promise<ShareEnvelope> {
  return storages.run(data.storage, () => currentEnvelope.signShareEnvelope(envelope))
}

export class Peer {
  readonly data: PeerData
  readonly version: PeerVersion
  readonly notices: string[] = []
  readonly sent: ShareEnvelope[] = []
  requests: FolderAccessRequest[] = []
  transmit: (envelope: ShareEnvelope) => void = () => {}
  private readonly actions: ReturnType<typeof createAccessActions> | ReturnType<typeof createLegacyAccessActions>
  private readonly requestKeys: { current: Record<string, RequestKeyEntry> } = { current: {} }

  constructor(data: PeerData, version: PeerVersion, options: { ownsFolder?: boolean; shared?: boolean; folderName?: string; cid?: string } = {}) {
    this.data = data
    this.version = version
    const did = data.identity.did
    const folder = { ...makeFolder({ id: folderId, name: options.folderName ?? 'Shared', parentId: null, color: 'teal', roomId, now: '2026-01-01T00:00:00.000Z', nodeId: did }), shareEnabled: true, lastCid: options.cid }
    const network = {
      ...networkStub(),
      broadcastShare: (payload: BroadcastSharePayload, targetRoom?: string) => {
        const envelope = { ...payload, from: did, roomId: targetRoom ?? roomId, sentAt: new Date().toISOString() } as ShareEnvelope
        void this.sign(envelope).then((signed) => {
          // As on the real wire: JSON, so undefined fields are gone.
          const wire = JSON.parse(JSON.stringify(signed)) as ShareEnvelope
          this.sent.push(wire)
          this.transmit(wire)
        })
      },
    }
    const shared = {
      folderAccessModesRef: { current: { [folderId]: options.shared ? 'shared-approval' as const : 'approval' as const } },
      handledAccessRequestsRef: { current: {} as Record<string, HandledAccessRequest> },
      folderKeysRef: { current: data.folderKeys },
      networkRef: { current: network as never },
      openFolderAccessRequests: () => {},
      setFolderAccessRequests: (update: Parameters<typeof applyStateUpdate<FolderAccessRequest[]>>[1]) => { this.requests = applyStateUpdate(this.requests, update) },
      setFolderKeys: (update: Parameters<typeof applyStateUpdate<Record<string, string>>>[1]) => { data.folderKeys = applyStateUpdate(data.folderKeys, update) },
      setImportKeys: () => {},
      setNotice: (update: Parameters<typeof applyStateUpdate<Notice>>[1]) => { this.notices.push(applyStateUpdate<Notice>({ tone: 'info', text: '' }, update).text) },
      setPendingShares: () => {},
      settingsRef: { current: settingsStub(did) },
      snapshotRef: { current: { ...createInitialSnapshot(did), folders: options.ownsFolder ? [folder] : [], files: [], activity: [] } },
    }
    this.actions = storages.run(data.storage, () => version === 'current'
      ? createAccessActions({ ...shared, accessRequestKeysRef: this.requestKeys, folderAccessGrantsRef: { current: loadFolderAccessGrants() }, hybridAccessPeersRef: { current: createHybridAccessPeers() } })
      : createLegacyAccessActions({ ...shared, accessRequestKeysRef: this.requestKeys as unknown as { current: Record<string, LegacyRequestKeyEntry> }, folderAccessGrantsRef: { current: loadFolderAccessGrants() } }))
  }

  get did(): string { return this.data.identity.did }

  private sign(envelope: ShareEnvelope): Promise<ShareEnvelope> {
    return (this.version === 'current' ? currentEnvelope : legacyEnvelope).signShareEnvelope(envelope)
  }

  request(ownerDid: string, accessGrantMode: 'owner' | 'shared' = 'owner'): Promise<void> {
    const share: PendingShare = {
      type: 'folder-share', from: 'share-url', roomId, sentAt: '', receivedAt: '', clock: 0, folderId, folderName: 'Shared',
      ownerNodeId: ownerDid, accessGrantMode, folderKeyHash: folderKeyHash(folderId, folderKey), autoImport: true,
    }
    // Skip the 25 second pause between two sends of the same request.
    for (const entry of Object.values(this.requestKeys.current)) entry.sentAt = 0
    return storages.run(this.data.storage, () => this.actions.requestFolderAccess(share))
  }

  /** Verifies and dispatches like p2p.ts and appEnvelopeActions.ts of the same version. */
  receive(value: unknown): Promise<void> {
    return storages.run(this.data.storage, async () => {
      const { parseEnvelope, verifyShareEnvelope } = this.version === 'current' ? currentEnvelope : legacyEnvelope
      const envelope = parseEnvelope(value)
      if (!envelope || !await verifyShareEnvelope(envelope)) return
      if (envelope.type === 'folder-access-request' || envelope.type === 'folder-access-request-v2') this.actions.handleFolderAccessRequest(envelope)
      if (envelope.type === 'folder-access-grant' || envelope.type === 'folder-access-grant-v2') await this.actions.handleFolderAccessGrant(envelope)
      if (envelope.type === 'folder-access-denied') this.actions.handleFolderAccessDenied(envelope)
    })
  }

  approve(request = this.requests[0]): Promise<void> {
    if (!request) throw new Error('no access request to approve')
    return storages.run(this.data.storage, () => this.actions.approveFolderAccess(request))
  }

  sentTypes(): string[] { return this.sent.map((envelope) => envelope.type) }
}

/** Connects peers. `tap` sees every message and may replace it, or drop it by returning undefined. */
export function connect(peers: Peer[], tap: (envelope: ShareEnvelope) => ShareEnvelope | undefined | Promise<ShareEnvelope | undefined> = (envelope) => envelope): void {
  for (const peer of peers) {
    peer.transmit = (envelope) => {
      void Promise.resolve(tap(envelope)).then((wire) => {
        if (wire) for (const other of peers) if (other !== peer) void other.receive(wire)
      })
    }
  }
}

export async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    if (condition()) return
    await new Promise((resolve) => { setTimeout(resolve, 5) })
  }
  throw new Error(`timed out: ${what}`)
}

/** Lets everything in flight finish, for asserting that something did not happen. */
export async function settle(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 80) })
}
