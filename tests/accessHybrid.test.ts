import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { createHybridAccessRequestKey, decryptFolderKeyHybrid, encryptFolderKeyHybrid, hybridAccessRequestId, isHybridAccessRequest, type HybridAccessGrant, type HybridGrantContext } from '../src/crypto/accessGrantHybrid.js'
import { folderKeyHash } from '../src/crypto/folderKeyProof.js'
import { base64ToBytes, bytesToBase64, toArrayBuffer } from '../src/crypto/cryptoEncoding.js'
import type { ShareEnvelope } from '../src/p2p/p2pTypes.js'
import { connect, folderId, folderKey, newPeerData, Peer, settle, signAs, waitFor, type PeerData, type PeerVersion } from './accessPeerHarness.js'

const envelopeSuite = 'tc-storage/folder-access/p256-mlkem768-hkdfsha256-aes256gcm'

function flipFirst(value: string): string {
  return (value[0] === 'A' ? 'B' : 'A') + value.slice(1)
}

async function handover(requesterVersion: PeerVersion, approverVersion: PeerVersion, requesterData?: PeerData, approverData?: PeerData) {
  const requester = new Peer(requesterData ?? await newPeerData(), requesterVersion)
  const approver = new Peer(approverData ?? await newPeerData({ [folderId]: folderKey }), approverVersion, { ownsFolder: true })
  connect([requester, approver])
  await requester.request(approver.did)
  await waitFor(() => approver.requests.length === 1, 'the request is listed')
  await approver.approve()
  await waitFor(() => requester.data.folderKeys[folderId] === folderKey, 'the folder key arrives')
  await settle()
  return { requester, approver }
}

// --- Handover between versions ------------------------------------------------------------------

test('two current versions hand the key over with the hybrid method only', async () => {
  const { requester, approver } = await handover('current', 'current')
  // Both requests are signed concurrently, so either may reach the wire first.
  assert.deepEqual(requester.sentTypes().sort(), ['folder-access-request', 'folder-access-request-v2'])
  assert.deepEqual(approver.sentTypes(), ['folder-access-grant-v2'])
})

test('a P-256-only requester still receives the key from a current approver', async () => {
  const { approver } = await handover('p256', 'current')
  assert.deepEqual(approver.sentTypes(), ['folder-access-grant'])
})

test('a current requester still receives the key from a P-256-only approver', async () => {
  const { approver } = await handover('current', 'p256')
  assert.deepEqual(approver.sentTypes(), ['folder-access-grant'])
})

test('approvals and folder keys from before the update stay valid', async () => {
  const { requester, approver } = await handover('p256', 'p256')
  const approverBefore = [...approver.data.storage]
  const updatedApprover = new Peer(approver.data, 'current', { ownsFolder: true })
  for (const entry of approverBefore) assert.ok([...approver.data.storage].some(([key, value]) => key === entry[0] && value === entry[1]))
  // The same node opens the invite again after its own update, without the key.
  requester.data.folderKeys = {}
  const updatedRequester = new Peer(requester.data, 'current')
  connect([updatedRequester, updatedApprover])
  await updatedRequester.request(updatedApprover.did)
  await waitFor(() => updatedRequester.data.folderKeys[folderId] === folderKey, 'the key arrives without a new approval')
  assert.equal(updatedApprover.requests.length, 0)
  assert.equal(updatedApprover.data.folderKeys[folderId], folderKey)
  assert.deepEqual(updatedApprover.sentTypes(), ['folder-access-grant-v2'])
})

// --- Downgrade ----------------------------------------------------------------------------------

test('a first contact is not downgraded when the hybrid request is held back', async () => {
  const requester = new Peer(await newPeerData(), 'current')
  const approver = new Peer(await newPeerData({ [folderId]: folderKey }), 'current', { ownsFolder: true })
  let holdBack = true
  connect([requester, approver], (envelope) => holdBack && envelope.type === 'folder-access-request-v2' ? undefined : envelope)
  await requester.request(approver.did)
  await settle()
  assert.equal(approver.requests.length, 0)
  assert.deepEqual(approver.sent, [])

  holdBack = false
  await requester.request(approver.did)
  await waitFor(() => approver.requests.length === 1, 'the resend is listed')
  await approver.approve()
  await waitFor(() => requester.data.folderKeys[folderId] === folderKey, 'the folder key arrives')
  assert.deepEqual(approver.sentTypes(), ['folder-access-grant-v2'])
})

test('an approver refuses a P-256-only request from a node confirmed to support the hybrid method, also after a restart', async () => {
  const { requester, approver } = await handover('current', 'current')
  requester.data.folderKeys = {}
  const downgraded = new Peer(requester.data, 'p256')
  const restarted = new Peer(approver.data, 'current', { ownsFolder: true })
  connect([downgraded, restarted])
  await downgraded.request(restarted.did)
  await waitFor(() => restarted.notices.length > 0, 'the owner is told')
  await downgraded.request(restarted.did)
  await settle()
  assert.match(restarted.notices[0]!, /古い方式の参加リクエストを拒否/)
  assert.equal(restarted.notices.length, 1, 'a resend does not repeat the notice')
  assert.equal(restarted.requests.length, 0)
  assert.deepEqual(restarted.sent, [], 'the earlier approval must not trigger a silent P-256-only grant')
  assert.equal(downgraded.data.folderKeys[folderId], undefined)
})

test('a replayed P-256-only request cannot be approved next to a pending hybrid one', async () => {
  const requesterData = await newPeerData()
  const old = new Peer(requesterData, 'p256')
  const approver = new Peer(await newPeerData({ [folderId]: folderKey }), 'current', { ownsFolder: true })
  connect([old, approver])
  await old.request(approver.did)
  await waitFor(() => approver.requests.length === 1, 'the old request is listed')
  const staleRow = approver.requests[0]!

  const updated = new Peer(requesterData, 'current')
  connect([updated, approver])
  await updated.request(approver.did)
  await waitFor(() => approver.requests.length === 2, 'the hybrid request is listed')
  await approver.approve(staleRow)
  await settle()
  assert.deepEqual(approver.sent, [])
  assert.deepEqual(approver.requests.map((request) => Boolean(request.kemPublicKey)), [true])
})

test('a requester neither offers P-256 alone to a confirmed owner nor accepts it from them', async () => {
  const { requester, approver } = await handover('current', 'current')
  requester.data.folderKeys = {}
  const restarted = new Peer(requester.data, 'current')
  const downgraded = new Peer(approver.data, 'p256', { ownsFolder: true })
  connect([restarted, downgraded])
  await restarted.request(downgraded.did)
  await settle()
  assert.deepEqual(restarted.sentTypes(), ['folder-access-request-v2'])
  assert.deepEqual(downgraded.sent, [])

  // Shared approval has to offer both methods because other approvers may be older, so there a
  // P-256-only grant can come back. The one of the confirmed node is refused.
  const sharedRequester = new Peer(requester.data, 'current')
  connect([sharedRequester, downgraded])
  await sharedRequester.request(downgraded.did, 'shared')
  await waitFor(() => downgraded.sent.length === 1, 'the old version answers')
  await waitFor(() => sharedRequester.notices.some((text) => text.includes('古い方式の承認レスポンスを拒否')), 'the grant is refused')
  assert.deepEqual(downgraded.sentTypes(), ['folder-access-grant'])
  assert.equal(sharedRequester.data.folderKeys[folderId], undefined)
})

test('an unknown version or suite is ignored without falling back', async () => {
  for (const change of [{ accessVersion: 3 }, { accessSuite: 'other' }, { accessSuite: undefined }, { requestId: 'request-a' }, { accessKemPublicKey: undefined }]) {
    const requesterData = await newPeerData()
    const requester = new Peer(requesterData, 'current')
    const approver = new Peer(await newPeerData({ [folderId]: folderKey }), 'current', { ownsFolder: true })
    // Signed by the requester, so that only the checks behind the signature can refuse it.
    connect([requester, approver], (envelope) => envelope.type === 'folder-access-request-v2' ? signAs(requesterData, { ...envelope, ...change }) : envelope)
    await requester.request(approver.did)
    await settle()
    assert.equal(approver.requests.length, 0, JSON.stringify(change))
    assert.deepEqual(approver.sent, [])
  }
})

test('a grant of an unknown suite does not mark the request as answered for other approvers', async () => {
  const requester = new Peer(await newPeerData(), 'current')
  const first = new Peer(await newPeerData({ [folderId]: folderKey }), 'current', { ownsFolder: true, shared: true })
  const second = new Peer(await newPeerData({ [folderId]: folderKey }), 'current', { ownsFolder: true, shared: true })
  let suite = 'other'
  connect([requester, first, second], (envelope) => envelope.type === 'folder-access-grant-v2' ? signAs(first.data, { ...envelope, accessSuite: suite }) : envelope)
  await requester.request(first.did, 'shared')
  await waitFor(() => first.requests.length === 1 && second.requests.length === 1, 'both approvers list the request')
  const request = first.requests[0]!
  await first.approve(request)
  await waitFor(() => first.sent.length === 1, 'the grant is sent')
  await settle()
  assert.equal(second.requests.length, 1)

  suite = envelopeSuite
  await first.approve(request)
  await waitFor(() => second.requests.length === 0, 'a known grant clears the request')
  await waitFor(() => requester.data.folderKeys[folderId] === folderKey, 'the folder key arrives')
})

// --- Tampering ----------------------------------------------------------------------------------

test('a changed grant is refused, whether or not it is signed again', async () => {
  const changes: Array<(grant: ShareEnvelope) => Partial<ShareEnvelope>> = [
    (grant) => ({ accessGrantCipherText: flipFirst(grant.accessGrantCipherText!) }),
    (grant) => ({ accessGrantIv: flipFirst(grant.accessGrantIv!) }),
    (grant) => ({ accessGrantKemCipherText: flipFirst(grant.accessGrantKemCipherText!) }),
    (grant) => ({ accessGrantPublicKey: grant.accessGrantPublicKey!.slice(0, -4) + 'AAAA' }),
    () => ({ accessVersion: 1 }),
    () => ({ accessSuite: `${envelopeSuite}/x` }),
    () => ({ type: 'folder-access-grant' }),
  ]
  await Promise.all(changes.flatMap((change, index) => [false, true].map(async (signedAgain) => {
    const requester = new Peer(await newPeerData(), 'current')
    const approver = new Peer(await newPeerData({ [folderId]: folderKey }), 'current', { ownsFolder: true })
    connect([requester, approver], (envelope) => {
      if (envelope.type !== 'folder-access-grant-v2') return envelope
      const changed = { ...envelope, ...change(envelope) }
      return signedAgain ? signAs(approver.data, changed) : changed
    })
    await requester.request(approver.did)
    await waitFor(() => approver.requests.length === 1, 'the request is listed')
    await approver.approve()
    await waitFor(() => approver.sent.length === 1, 'the grant is sent')
    await settle()
    assert.equal(requester.data.folderKeys[folderId], undefined, `change ${index}, signed again: ${signedAgain}`)
  })))
})

test('the key is bound to the room, folder, key hash, request and both nodes', async () => {
  const request = await createHybridAccessRequestKey()
  const context: HybridGrantContext = { roomId: 'r', folderId: 'f', folderKeyHash: 'h', requestId: hybridAccessRequestId(request), requesterNodeId: 'did:a', approverNodeId: 'did:b' }
  const grant = await encryptFolderKeyHybrid(folderKey, request, context)
  assert.equal(await decryptFolderKeyHybrid(grant, request, context), folderKey)
  for (const name of Object.keys(context) as Array<keyof HybridGrantContext>) {
    await assert.rejects(decryptFolderKeyHybrid(grant, request, { ...context, [name]: `${context[name]}x` }), name)
  }
  // Moving a character across a boundary must not give the same input.
  await assert.rejects(decryptFolderKeyHybrid(grant, request, { ...context, roomId: 'rf', folderId: '' }))
  // Either private key alone is not enough.
  const other = await createHybridAccessRequestKey()
  await assert.rejects(decryptFolderKeyHybrid(grant, { ...request, kemSecretKey: other.kemSecretKey }, context))
  await assert.rejects(decryptFolderKeyHybrid(grant, { ...request, privateKey: other.privateKey }, context))
})

test('malformed public keys are refused', async () => {
  const request = await createHybridAccessRequestKey()
  const fields = { requestId: hybridAccessRequestId(request), accessVersion: 2, accessSuite: envelopeSuite, accessPublicKey: request.publicKey, accessKemPublicKey: request.kemPublicKey }
  assert.equal(isHybridAccessRequest(fields), true)
  assert.equal(isHybridAccessRequest({ ...fields, accessPublicKey: request.publicKey.slice(4) }), false)
  assert.equal(isHybridAccessRequest({ ...fields, accessKemPublicKey: `${request.kemPublicKey}AAAA` }), false)
  assert.equal(isHybridAccessRequest({ ...fields, accessKemPublicKey: '!'.repeat(1579) }), false)
  // Right length, but the coefficients exceed the modulus.
  const invalidKem = bytesToBase64(new Uint8Array(1184).fill(255)).replace(/=+$/, '').replaceAll('/', '_')
  await assert.rejects(encryptFolderKeyHybrid(folderKey, { publicKey: request.publicKey, kemPublicKey: invalidKem }, { roomId: 'r', folderId: 'f', folderKeyHash: 'h', requestId: 'i', requesterNodeId: 'a', approverNodeId: 'b' }))
})

// --- Vectors shared with the CLI ------------------------------------------------------------------

// The requester's private values are not in the file: they are the SHA-256 (P-256) and SHA-512
// (ML-KEM seed) of the public dummy text `requester`.
type Vector = { source: string; requester: string; publicKey: string; kemPublicKey: string; context: Omit<HybridGrantContext, 'folderKeyHash'>; grant: HybridAccessGrant; folderKey: string }

test('opens the vectors made by this app and by the CLI', async () => {
  const vectors = JSON.parse(readFileSync('tools/storage-cli/internal/protocol/testdata/folder-access-v2.json', 'utf8')) as Vector[]
  assert.deepEqual(vectors.map((vector) => vector.source), ['web', 'cli'])
  for (const vector of vectors) {
    const kem = ml_kem768.keygen(new Uint8Array(createHash('sha512').update(vector.requester).digest()))
    const point = fromBase64Url(vector.publicKey)
    const privateKey = await crypto.subtle.importKey('jwk', {
      kty: 'EC', crv: 'P-256', d: createHash('sha256').update(vector.requester).digest('base64url'), x: toBase64Url(point.slice(1, 33)), y: toBase64Url(point.slice(33)),
    }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
    assert.equal(toBase64Url(kem.publicKey), vector.kemPublicKey)
    assert.equal(hybridAccessRequestId(vector), vector.context.requestId)
    const request = { privateKey, kemSecretKey: kem.secretKey, publicKey: vector.publicKey, kemPublicKey: vector.kemPublicKey }
    assert.equal(await decryptFolderKeyHybrid(vector.grant, request, { ...vector.context, folderKeyHash: folderKeyHash(vector.context.folderId, vector.folderKey) }), vector.folderKey)
  }
})

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array {
  return new Uint8Array(toArrayBuffer(base64ToBytes(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '='))))
}
