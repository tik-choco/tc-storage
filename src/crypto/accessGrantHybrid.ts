import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { base64ToBytes, bytesToBase64, concatBytes, toArrayBuffer } from './cryptoEncoding.js'
import { sha256 } from './cryptoFallback.js'

// Folder key handover, method 2: P-256 ECDH and ML-KEM-768, combined with HKDF-SHA-256 for
// AES-256-GCM. Both shared secrets enter the key derivation, so the folder key stays secret while
// either method holds. The wire format is specified in docs/folder-access-key-exchange.md and is
// implemented a second time in tools/storage-cli/internal/protocol/accessgrant_hybrid.go.
//
// Any change to the inputs, their order or the algorithms needs a new suite name.
export const accessGrantVersion = 2
export const accessGrantSuite = 'tc-storage/folder-access/p256-mlkem768-hkdfsha256-aes256gcm'

const requestIdLabel = 'tc-storage/folder-access/request-id'
const grantLabel = 'tc-storage/folder-access/grant'
const p256PublicKeyBytes = 65
const kemPublicKeyBytes = 1184
const kemCipherTextBytes = 1088
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const ecdhAlgorithm = { name: 'ECDH', namedCurve: 'P-256' } as const

/** The requester's keys for one request. Memory only: a reload mints a new request. */
export type HybridAccessRequestKey = {
  privateKey: CryptoKey
  kemSecretKey: Uint8Array
  publicKey: string
  kemPublicKey: string
}

export type HybridAccessPublicKeys = Pick<HybridAccessRequestKey, 'publicKey' | 'kemPublicKey'>

/** Everything the derived key is bound to besides the method and the public keys. */
export type HybridGrantContext = {
  roomId: string
  folderId: string
  folderKeyHash: string
  requestId: string
  requesterNodeId: string
  approverNodeId: string
}

export type HybridAccessGrant = {
  cipherText: string
  iv: string
  kemCipherText: string
  publicKey: string
}

export async function createHybridAccessRequestKey(): Promise<HybridAccessRequestKey> {
  const pair = await createEcdhPair()
  const kem = ml_kem768.keygen()
  return {
    privateKey: pair.privateKey,
    kemSecretKey: kem.secretKey,
    publicKey: await exportPublicKey(pair.publicKey),
    kemPublicKey: toBase64Url(kem.publicKey),
  }
}

/**
 * The request id of a requester that supports method 2 is derived from its method 2 public keys.
 * Every implementation treats request ids as opaque, so the P-256-only request can carry this id
 * too: its signature then also proves that the requester supports method 2, and an approver that
 * does as well never answers it with P-256 alone -- even if the method 2 request got lost.
 */
export function hybridAccessRequestId(keys: HybridAccessPublicKeys): string {
  const { ecdh, kem } = decodePublicKeys(keys)
  return `access-v2.${toBase64Url(sha256(encodeParts([requestIdLabel, String(accessGrantVersion), accessGrantSuite, ecdh, kem])))}`
}

/** True for any request id that promises method 2 or a later method. */
export function requestIdPromisesHybrid(requestId: string): boolean {
  return /^access-v\d+\./.test(requestId)
}

export function isHybridAccessRequest(request: { requestId?: string; accessVersion?: number; accessSuite?: string; accessPublicKey?: string; accessKemPublicKey?: string }): boolean {
  if (request.accessVersion !== accessGrantVersion || request.accessSuite !== accessGrantSuite) return false
  if (typeof request.accessPublicKey !== 'string' || typeof request.accessKemPublicKey !== 'string') return false
  try {
    return request.requestId === hybridAccessRequestId({ publicKey: request.accessPublicKey, kemPublicKey: request.accessKemPublicKey })
  } catch {
    return false
  }
}

export async function encryptFolderKeyHybrid(folderKey: string, request: HybridAccessPublicKeys, context: HybridGrantContext): Promise<HybridAccessGrant> {
  const { ecdh, kem } = decodePublicKeys(request)
  const requesterKey = await importPublicKey(ecdh)
  const own = await createEcdhPair()
  const publicKey = await exportPublicKey(own.publicKey)
  const { cipherText, sharedSecret } = ml_kem768.encapsulate(kem)
  try {
    const { key, info } = await deriveGrantKey(own.privateKey, requesterKey, sharedSecret, [ecdh, kem, fromBase64Url(publicKey), cipherText], context)
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12))
    const encrypted = await globalThis.crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: info }, key, encoder.encode(JSON.stringify({ key: folderKey })))
    return { cipherText: bytesToBase64(new Uint8Array(encrypted)), iv: bytesToBase64(iv), kemCipherText: toBase64Url(cipherText), publicKey }
  } finally {
    sharedSecret.fill(0)
  }
}

/** Rejects when any bound value or any part of the grant differs from what the approver used. */
export async function decryptFolderKeyHybrid(grant: HybridAccessGrant, request: HybridAccessRequestKey, context: HybridGrantContext): Promise<string> {
  const { ecdh, kem } = decodePublicKeys(request)
  const approverPublicKey = decodeExact(grant.publicKey, p256PublicKeyBytes)
  const kemCipherText = decodeExact(grant.kemCipherText, kemCipherTextBytes)
  const approverKey = await importPublicKey(approverPublicKey)
  // A changed ciphertext does not fail here (ML-KEM rejects implicitly); it yields another secret
  // and AES-GCM fails below.
  const sharedSecret = ml_kem768.decapsulate(kemCipherText, request.kemSecretKey)
  try {
    const { key, info } = await deriveGrantKey(request.privateKey, approverKey, sharedSecret, [ecdh, kem, approverPublicKey, kemCipherText], context)
    const decrypted = await globalThis.crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(base64ToBytes(grant.iv)), additionalData: info },
      key,
      toArrayBuffer(base64ToBytes(grant.cipherText)),
    )
    const payload = JSON.parse(decoder.decode(decrypted)) as { key?: unknown }
    if (typeof payload.key !== 'string' || !payload.key) throw new Error('共有キーが承認レスポンスに含まれていません')
    return payload.key
  } finally {
    sharedSecret.fill(0)
  }
}

async function deriveGrantKey(privateKey: CryptoKey, publicKey: CryptoKey, kemSecret: Uint8Array, exchange: Uint8Array[], context: HybridGrantContext): Promise<{ key: CryptoKey; info: ArrayBuffer }> {
  const transcript = sha256(encodeParts([
    grantLabel, String(accessGrantVersion), accessGrantSuite,
    context.roomId, context.folderId, context.folderKeyHash, context.requestId, context.requesterNodeId, context.approverNodeId,
    ...exchange,
  ]))
  // HKDF info is length-limited in some WebCrypto implementations, hence the hash. The method is
  // repeated in clear so that the domain separation does not depend on the hash alone.
  const info = toArrayBuffer(encodeParts([grantLabel, String(accessGrantVersion), accessGrantSuite, transcript]))
  const ecdhSecret = new Uint8Array(await globalThis.crypto.subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256))
  const secrets = concatBytes(kemSecret, ecdhSecret)
  try {
    const material = await globalThis.crypto.subtle.importKey('raw', toArrayBuffer(secrets), 'HKDF', false, ['deriveKey'])
    const key = await globalThis.crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
    return { key, info }
  } finally {
    ecdhSecret.fill(0)
    secrets.fill(0)
  }
}

/** Unambiguous concatenation: every part is preceded by its byte length (32-bit big endian). */
function encodeParts(parts: Array<string | Uint8Array>): Uint8Array {
  return concatBytes(...parts.flatMap((part) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part
    const length = new Uint8Array(4)
    new DataView(length.buffer).setUint32(0, bytes.length)
    return [length, bytes]
  }))
}

function createEcdhPair(): Promise<CryptoKeyPair> {
  return globalThis.crypto.subtle.generateKey(ecdhAlgorithm, false, ['deriveBits']) as Promise<CryptoKeyPair>
}

async function exportPublicKey(key: CryptoKey): Promise<string> {
  return toBase64Url(new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', key)))
}

function importPublicKey(bytes: Uint8Array): Promise<CryptoKey> {
  return globalThis.crypto.subtle.importKey('raw', toArrayBuffer(bytes), ecdhAlgorithm, false, [])
}

function decodePublicKeys(keys: HybridAccessPublicKeys): { ecdh: Uint8Array; kem: Uint8Array } {
  return { ecdh: decodeExact(keys.publicKey, p256PublicKeyBytes), kem: decodeExact(keys.kemPublicKey, kemPublicKeyBytes) }
}

function decodeExact(value: string, length: number): Uint8Array {
  // Checked before decoding so that an oversized field costs nothing.
  if (value.length !== Math.ceil(length * 4 / 3)) throw new Error('鍵交換の値の長さが正しくありません')
  const bytes = fromBase64Url(value)
  if (bytes.length !== length) throw new Error('鍵交換の値の長さが正しくありません')
  return bytes
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  return base64ToBytes(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))
}
