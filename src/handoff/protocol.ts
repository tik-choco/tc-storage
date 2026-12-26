import { unb64u } from './handoffLink.js'
import { toArrayBuffer } from '../crypto/cryptoEncoding.js'

export const MAX_FRAME = 16 * 1024
export const CHUNK_BYTES = 15 * 1024
// Protocol 1 receivers acknowledge every 8 chunks. Waiting for each of those ACKs costs about
// three round trips per 120 KiB (0.2 MiB/s at 200 ms), so keep three groups in flight. Released
// protocol 1 receivers fail once 32 frames wait in their queue; never exceed that.
export const WINDOW_CHUNKS = 8
export const LEGACY_WINDOW_CHUNKS = 3 * WINDOW_CHUNKS
// Resumable (protocol 2) peers. The window bounds unacknowledged plaintext on both
// sides to 960 KiB, below mistlib's 1 MiB bufferedAmount high watermark.
export const RESUMABLE_WINDOW_CHUNKS = 64
export const RESUMABLE_ACK_CHUNKS = 16
// Chunk indexes are uint32 (about 60 TiB per file) and offsets stay far below 2^53.
export const MAX_TOTAL = 16 * 1024 ** 4
// Files already in TC Storage are decoded from in-memory data URLs.
export const MAX_STORED_TOTAL = 1024 ** 3
export const MAX_FILES = 128
const HEADER = 22 // version, type, file index, chunk index, 12-byte IV
const TAG = 16
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
export const FrameType = { Challenge: 1, Auth: 2, Manifest: 3, Accept: 4, Data: 5, Ack: 6, FileEnd: 7, FileOk: 8, Done: 9, Verified: 10, Cancel: 11 } as const
export type FrameKind = typeof FrameType[keyof typeof FrameType]
export interface Frame { type: FrameKind; file: number; chunk: number; body: Uint8Array<ArrayBuffer> }
export type Direction = 'sender' | 'receiver'
export const jsonBytes = (value: unknown) => encoder.encode(JSON.stringify(value))
export const readJson = (bytes: Uint8Array): unknown => JSON.parse(decoder.decode(bytes))
export interface FileInfo { name: string; size: number; mime: string }
export function validateManifest(value: unknown): FileInfo[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_FILES) throw new Error('Invalid file list')
  let total = 0
  const files = value.map((p: Partial<FileInfo>) => {
    if (!p || typeof p.name !== 'string' || !p.name || p.name.length > 255 || /[\\/\u0000-\u001f\u007f]/.test(p.name) ||
        p.name === '.' || p.name === '..' || typeof p.mime !== 'string' || p.mime.length > 200 ||
        !Number.isSafeInteger(p.size) || p.size! < 0) throw new Error('Invalid file metadata')
    total += p.size!
    return { name: p.name, size: p.size!, mime: p.mime }
  })
  if (total > MAX_TOTAL) throw new Error('Transfer exceeds size limit')
  if (jsonBytes(files).length > MAX_FRAME - HEADER - TAG) throw new Error('File list is too large')
  return files
}

export class HandoffKeys {
  private root: CryptoKey
  private room: string
  private constructor(root: CryptoKey, room: string) { this.root = root; this.room = room }
  static async create(key: string, room: string): Promise<HandoffKeys> {
    const raw = unb64u(key)
    try { return new HandoffKeys(await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']), room) }
    finally { raw.fill(0) }
  }
  private params(info: string) {
    return { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('tc-handoff/v1/' + this.room), info: encoder.encode(info) }
  }
  async codec(direction: Direction, context?: string): Promise<FrameCodec> {
    const key = await crypto.subtle.deriveKey(this.params('aes/' + direction + '/' + (context ?? 'bootstrap')), this.root,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
    return new FrameCodec(key, this.room, direction, context !== undefined)
  }
  async authKey(): Promise<CryptoKey> {
    return crypto.subtle.deriveKey(this.params('auth'), this.root, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify'])
  }
}
export const proofBytes = (challenge: string, nonce: string) => encoder.encode('tc-handoff/auth/v1/' + challenge + '/' + nonce)

/** The connection lost a frame. A resumable session reconnects instead of failing. */
export class LinkInterruptedError extends Error {}

/** Byte range of a chunk. Plain number arithmetic: exact for every offset below 2^53. */
export function chunkRange(size: number, chunk: number): { start: number; end: number } {
  const start = Math.min(size, chunk * CHUNK_BYTES)
  return { start, end: Math.min(size, start + CHUNK_BYTES) }
}

/** Bootstrap messages use random IVs; authenticated channel keys are unique to the
 * challenge + receiver nonce, with strict per-direction counters starting at zero. */
export class FrameCodec {
  private key: CryptoKey
  private aadPrefix: Uint8Array<ArrayBuffer>
  private channel: boolean
  private sendCounter = 0
  private receiveCounter = 0
  constructor(key: CryptoKey, room: string, direction: Direction, channel: boolean) {
    this.key = key; this.channel = channel
    this.aadPrefix = encoder.encode('tc-handoff/v1/' + room + '/' + direction + '/')
  }
  private aad(header: Uint8Array): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(this.aadPrefix.length + header.length)
    bytes.set(this.aadPrefix); bytes.set(header, this.aadPrefix.length)
    return bytes
  }
  async seal(type: FrameKind, body: Uint8Array = new Uint8Array(), file = 0, chunk = 0): Promise<Uint8Array<ArrayBuffer>> {
    if (body.length + HEADER + TAG > MAX_FRAME || !Number.isInteger(file) || file < 0 || file > 0xffffffff ||
        !Number.isInteger(chunk) || chunk < 0 || chunk > 0xffffffff) throw new Error('Invalid frame size or index')
    const header = new Uint8Array(HEADER), view = new DataView(header.buffer)
    header[0] = 1; header[1] = type; view.setUint32(2, file); view.setUint32(6, chunk)
    if (this.channel) {
      if (this.sendCounter >= Number.MAX_SAFE_INTEGER) throw new Error('Frame counter exhausted')
      view.setBigUint64(14, BigInt(this.sendCounter++))
    } else crypto.getRandomValues(header.subarray(10))
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: header.subarray(10), additionalData: this.aad(header) }, this.key, toArrayBuffer(body))
    const out = new Uint8Array(HEADER + encrypted.byteLength)
    out.set(header); out.set(new Uint8Array(encrypted), HEADER)
    return out
  }
  async open(bytes: Uint8Array): Promise<Frame> {
    if (bytes.length < HEADER + TAG || bytes.length > MAX_FRAME || bytes[0] !== 1) throw new Error('Invalid frame')
    const header = new Uint8Array(bytes.subarray(0, HEADER)), view = new DataView(header.buffer)
    if (this.channel && (view.getUint32(10) !== 0 || view.getBigUint64(14) !== BigInt(this.receiveCounter))) throw new Error('Unexpected frame sequence')
    const body = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: header.subarray(10), additionalData: this.aad(header) },
      this.key, toArrayBuffer(bytes.subarray(HEADER))))
    if (!Object.values(FrameType).includes(header[1] as FrameKind)) throw new Error('Unknown frame type')
    if (this.channel) this.receiveCounter++
    return { type: header[1] as FrameKind, file: view.getUint32(2), chunk: view.getUint32(6), body }
  }
  /** For resumable channels: mistlib may flush frames of a previous connection after a
   * reconnect, or drop frames from its bounded reconnect queue. Skip the former and
   * report the latter as an interruption; neither ever reaches the session as data. */
  async openResumable(bytes: Uint8Array): Promise<Frame | undefined> {
    if (bytes.length < HEADER + TAG || bytes.length > MAX_FRAME) return
    const counter = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(14)
    if (counter < BigInt(this.receiveCounter)) return
    try { return await this.open(bytes) }
    catch (error) {
      // Nothing authentic has arrived on this connection yet: a leftover frame.
      if (this.receiveCounter === 0) return
      throw new LinkInterruptedError('Frame sequence interrupted', { cause: error })
    }
  }
}

