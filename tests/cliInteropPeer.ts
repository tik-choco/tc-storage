import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { didIdentityMirrorKey, type DidIdentity } from '../src/crypto/didIdentity.js'
import { bytesToBase64, toArrayBuffer } from '../src/crypto/cryptoEncoding.js'
import type { EncryptedPayload } from '../src/crypto/crypto.js'
import { folderKeyHash } from '../src/crypto/folderKeyProof.js'
import type { FileBundle, FolderBundle } from '../src/storage/domain.js'
import { folderId, folderKey, newPeerData, Peer, roomId, type PeerVersion } from './accessPeerHarness.js'

// The web app as the owner of a shared folder, for tools/storage-cli/internal/app/interop_test.go:
// one JSON message per line on stdin and stdout. Started by scripts/folder-access-interop.mjs.
// Arguments: the version to run and a file that keeps the owner's identity across starts.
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
const folder = { id: folderId, name: 'Shared', parentId: null, createdAt: now, updatedAt: now } as FolderBundle['folder']
const file = { id: 'file-1', folderId, name: 'hello.txt', size: 5, createdAt: now, updatedAt: now } as FileBundle['file']
const fileBundle: FileBundle = { version: 1, exportedAt: now, originNode: data.identity.did, folder, file: { ...file, dataUrl: 'data:text/plain;base64,aGVsbG8=' } }
const folderBundle: FolderBundle = { version: 1, exportedAt: now, originNode: data.identity.did, folder, folders: [folder], files: [{ ...file, lastShareCid: 'cid-file' }] }

const owner = new Peer(data, version, { ownsFolder: true, cid: 'cid-folder' })
owner.transmit = (envelope) => { print({ envelope }) }
const link = { v: 1, type: 'folder-share', roomId, folderId, folderName: 'Shared', ownerNodeId: owner.did, accessGrantMode: 'owner', folderKeyHash: folderKeyHash(folderId, folderKey) }
print({
  hello: {
    owner: owner.did,
    url: `https://example.test/#tc-share=${bytesToBase64(new TextEncoder().encode(JSON.stringify(link))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`,
    blobs: { 'cid-folder': await encryptForCli(folderBundle, folderKey), 'cid-file': await encryptForCli(fileBundle, folderKey) },
  },
})

for await (const line of createInterface({ input: process.stdin })) {
  await owner.receive(JSON.parse(line))
  // The user approves every request that is listed.
  if (owner.requests.length > 0) await owner.approve()
}

// The CLI reads only the older PBKDF2 payloads, not the HKDF ones the app writes today. That is
// separate from the key handover tested here.
async function encryptForCli(value: unknown, passphrase: string): Promise<EncryptedPayload> {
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
