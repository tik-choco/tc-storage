import assert from 'node:assert/strict'
import { createHash, createPrivateKey, createPublicKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { decryptJson, type EncryptedPayload } from '../src/crypto/crypto.js'
import { didIdentityMirrorKey, didKeyFromPublicKeyMultibase, publicKeyMultibaseFromEd25519, type DidIdentity } from '../src/crypto/didIdentity.js'
import { parseEnvelope, verifyShareEnvelope } from '../src/p2p/p2pEnvelope.js'
import { signAs } from './accessPeerHarness.js'

// The CLI checks the same files in tools/storage-cli/internal/protocol/web_vectors_test.go.
function readVectors<T>(name: string): T {
  return JSON.parse(readFileSync(`tools/storage-cli/internal/protocol/testdata/${name}`, 'utf8')) as T
}

/** The signing key is the SHA-256 of a public dummy text. */
function dummyIdentity(text: string): DidIdentity {
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), createHash('sha256').update(text).digest()])
  const spki = createPublicKey(createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' })
  const publicKeyMultibase = publicKeyMultibaseFromEd25519(new Uint8Array(spki.subarray(-32)))
  return { did: didKeyFromPublicKeyMultibase(publicKeyMultibase), method: 'did:key', keyType: 'Ed25519', publicKeyMultibase, privateKeyPkcs8: pkcs8.toString('base64'), createdAt: '2026-01-01T00:00:00.000Z' }
}

test('signs and verifies the share envelopes shared with the CLI', async () => {
  const { signer, envelopes } = readVectors<{ signer: string; envelopes: { name: string; envelope: unknown }[] }>('share-envelopes.json')
  const identity = dummyIdentity(signer)
  const data = { identity, storage: new Map([[didIdentityMirrorKey, JSON.stringify(identity)]]), folderKeys: {} }
  assert.ok(envelopes.length > 0)
  for (const vector of envelopes) {
    const envelope = parseEnvelope(vector.envelope)
    assert.ok(envelope, vector.name)
    assert.equal(await verifyShareEnvelope(envelope), true, vector.name)
    // Ed25519 is deterministic: the same signature means the same signed text.
    assert.equal((await signAs(data, envelope)).signature, envelope.signature, vector.name)
    assert.equal(await verifyShareEnvelope({ ...envelope, roomId: 'other-room' }), false, vector.name)
  }
})

test('decrypts the payloads made by this app and by the CLI', async () => {
  const vectors = readVectors<{ source: string; passphrase: string; value: unknown; payload: EncryptedPayload }[]>('encrypted-payloads.json')
  assert.deepEqual(vectors.map(({ source, payload }) => `${source} ${payload.kdf}`), ['web HKDF-SHA256', 'cli PBKDF2-SHA256'])
  for (const { passphrase, payload, value } of vectors) {
    assert.deepEqual(await decryptJson(payload, passphrase), value)
    await assert.rejects(decryptJson(payload, 'other'))
  }
})
