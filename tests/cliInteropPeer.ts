import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { didIdentityMirrorKey, type DidIdentity } from '../src/crypto/didIdentity.js'
import { bytesToBase64, toArrayBuffer } from '../src/crypto/cryptoEncoding.js'
import { encryptJson, type EncryptedPayload } from '../src/crypto/crypto.js'
import { folderKeyHash } from '../src/crypto/folderKeyProof.js'
import { parseEnvelope, verifyShareEnvelope } from '../src/p2p/p2pEnvelope.js'
import type { ShareEnvelope } from '../src/p2p/p2pTypes.js'
import { makeFolder, type FileBundle, type FolderBundle } from '../src/storage/domain.js'
import { folderId, folderKey, newPeerData, Peer, roomId, signAs, type PeerVersion } from './accessPeerHarness.js'

// The web app as the owner of a shared folder, for tools/storage-cli/internal/app/interop_test.go:
// one JSON message per line on stdin and stdout. Started by scripts/folder-access-interop.mjs.
// Arguments: the version to run and a file that keeps the owner's identity across starts.
// The current CLI gets names with ideographic spaces and content as the app encrypts it today. The
// P-256-only CLI can read neither, so it gets plain names and the older PBKDF2 encryption.
const currentCli = process.env.TC_INTEROP_CLI === 'current'
const version = process.argv[2] as PeerVersion
const identityPath = process.argv[3]!

const data = await newPeerData({ [folderId]: folderKey })
if (existsSync(identityPath)) {
  data.identity = JSON.parse(readFileSync(identityPath, 'utf8')) as DidIdentity
  data.storage.set(didIdentityMirrorKey, JSON.stringify(data.identity))
} else {
  writeFileSync(identityPath, JSON.stringify(data.identity), { mode: 0o600 })
}

const now = '2026-01-01T00:00:00.000Z'
const did = data.identity.did
const folderName = currentCli ? '共有\u3000資料' : 'Shared'
const folder: FolderBundle['folder'] = { ...makeFolder({ id: folderId, name: folderName, parentId: null, color: 'teal', roomId, now, nodeId: did }), shareEnabled: true, escrow: { mode: 'custom', room: 'dummy\u3000room' } }
const childFolder = makeFolder({ id: 'folder-child', name: '下位\u3000資料', parentId: folderId, color: 'blue', roomId, now, nodeId: did })
const file: FileBundle['file'] = { id: 'file-1', folderId, name: currentCli ? '報告\u3000書.txt' : 'hello.txt', mimeType: 'text/plain', size: 5, checksum: '', version: 1, starred: false, createdAt: now, updatedAt: now }
const legacyFile = { ...file, id: 'file-2', name: 'legacy.txt' }
const fileBundle = (record: FileBundle['file'], text: string): FileBundle => ({ version: 1, exportedAt: now, originNode: did, folder, file: { ...record, dataUrl: `data:text/plain;base64,${bytesToBase64(new TextEncoder().encode(text))}` } })
const folderBundle: FolderBundle = {
  version: 1, exportedAt: now, originNode: did, folder, folders: [folder],
  // The first file was also shared on its own, which stores a copy with another key.
  files: currentCli ? [{ ...file, lastCid: 'cid-file', lastShareCid: 'cid-file-share' }, { ...legacyFile, lastCid: 'cid-file-legacy' }] : [{ ...file, lastCid: 'cid-file' }],
}
const encrypt = currentCli ? encryptJson : encryptLegacy

const owner = new Peer(data, version, { ownsFolder: true, cid: 'cid-folder', folderName })
owner.transmit = (envelope) => { print({ envelope }) }
const link = { v: 1, type: 'folder-share', roomId, folderId, folderName, ownerNodeId: owner.did, accessGrantMode: 'owner', folderKeyHash: folderKeyHash(folderId, folderKey) }
print({
  hello: {
    owner: owner.did,
    url: `https://example.test/#tc-share=${bytesToBase64(new TextEncoder().encode(JSON.stringify(link))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`,
    blobs: {
      'cid-folder': await encrypt(folderBundle, folderKey),
      'cid-file': await encrypt(fileBundle(file, 'hello'), folderKey),
      'cid-file-share': await encrypt(fileBundle(file, 'hello'), 'dummy-file-share-key'),
      'cid-file-legacy': await encryptLegacy(fileBundle(legacyFile, 'older'), folderKey),
    },
  },
})

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line) as unknown
  if ((message as { announceFolder?: boolean }).announceFolder) {
    // What the app sends when a folder is added to the shared one, and when the shared one changes.
    for (const changed of [folder, childFolder]) {
      const envelope: ShareEnvelope = { type: 'folder-change', from: did, roomId, sentAt: now, clock: 1, changeType: 'folder-upserted', folderId, folderName, folder: changed }
      print({ envelope: await signAs(data, envelope) })
    }
    continue
  }
  const envelope = parseEnvelope(message)
  print({ checked: { type: envelope?.changeType ?? envelope?.type, verified: Boolean(envelope && await verifyShareEnvelope(envelope)) } })
  await owner.receive(message)
  // The user approves every request that is listed.
  if (owner.requests.length > 0) await owner.approve()
}

// The encryption of content before the app changed to HKDF.
async function encryptLegacy(value: unknown, passphrase: string): Promise<EncryptedPayload> {
  const encoder = new TextEncoder()
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const iterations = 210_000
  const material = await crypto.subtle.importKey('raw', toArrayBuffer(encoder.encode(passphrase)), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt'])
  const cipherText = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, toArrayBuffer(encoder.encode(JSON.stringify(value)))))
  return { version: 1, algorithm: 'AES-GCM', kdf: 'PBKDF2-SHA256', iterations, salt: bytesToBase64(salt), iv: bytesToBase64(iv), cipherText: bytesToBase64(cipherText) }
}

function print(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}
