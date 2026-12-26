import { base64ToBytes, bytesToBase64, hex } from '../crypto/cryptoEncoding.js'

export const HANDOFF_PREFIX = '#tc-handoff='
export const HANDOFF_LIFETIME = 5 * 60_000
export const isHandoffRoom = (room: string) => /^tch-/i.test(room)
export const validHandoffRoom = (room: string) => /^tch-[0-9a-f]{32}$/.test(room)
export const b64u = (bytes: Uint8Array) => bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export function unb64u(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error('Invalid handoff encoding')
  const result = new Uint8Array(base64ToBytes(value.replace(/-/g, '+').replace(/_/g, '/')))
  if (b64u(result) !== value) throw new Error('Invalid handoff encoding')
  return result
}

/** Sender capability. 2 = sliding window + resume. Older clients ignore the field. */
export const HANDOFF_PROTOCOL = 2
// Only advertise intervals that divide the original protocol 2 interval (16).
const ACK_CHUNKS = 8
export interface HandoffLink { v: 1; room: string; key: string; exp: number; n?: string; p?: number; ack?: typeof ACK_CHUNKS }
export function createHandoffLink(now = Date.now(), name?: string): HandoffLink {
  return { v: 1, room: 'tch-' + hex(crypto.getRandomValues(new Uint8Array(16))), key: b64u(crypto.getRandomValues(new Uint8Array(32))),
    exp: now + HANDOFF_LIFETIME, p: HANDOFF_PROTOCOL, ack: ACK_CHUNKS, ...(name ? { n: name.slice(0, 64) } : {}) }
}
export function encodeHandoffLink(link: HandoffLink, base = location.origin + location.pathname): string {
  const url = new URL(base)
  url.search = ''
  url.hash = HANDOFF_PREFIX + b64u(new TextEncoder().encode(JSON.stringify(link)))
  return url.href
}
export function decodeHandoffLink(value: string, now = Date.now()): HandoffLink {
  const hash = value.trim().startsWith('#') ? value.trim() : new URL(value.trim()).hash
  if (!hash.startsWith(HANDOFF_PREFIX) || hash.length > 2048) throw new Error('Invalid handoff link')
  const p = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(unb64u(hash.slice(HANDOFF_PREFIX.length)))) as Partial<HandoffLink>
  if (!p || p.v !== 1 || typeof p.room !== 'string' || !validHandoffRoom(p.room) ||
      typeof p.key !== 'string' || unb64u(p.key).length !== 32 || !Number.isSafeInteger(p.exp) ||
      (p.p !== undefined && !Number.isSafeInteger(p.p)) ||
      (p.n !== undefined && (typeof p.n !== 'string' || p.n.length > 64))) throw new Error('Invalid handoff link')
  if (p.exp! <= now) throw new Error('Handoff link expired')
  // Bound the lifetime of untrusted links, allowing some clock skew.
  if (p.exp! > now + HANDOFF_LIFETIME + 60_000) throw new Error('Invalid handoff expiration')
  return { v: 1, room: p.room, key: p.key, exp: p.exp!, n: p.n, p: p.p, ack: p.ack === ACK_CHUNKS ? ACK_CHUNKS : undefined }
}
// Non-secret history marker: a reload after URL scrubbing must not silently boot the full app.
export const GUEST_HISTORY_KEY = 'tcHandoffGuest'
export function isGuestHandoffEntry(): boolean {
  return location.hash.startsWith(HANDOFF_PREFIX) || history.state?.[GUEST_HISTORY_KEY] === true
}
export function leaveGuestHandoffEntry(): void {
  const state = { ...history.state }
  delete state[GUEST_HISTORY_KEY]
  history.replaceState(Object.keys(state).length ? state : null, '', location.pathname + location.search)
}
export function takeHandoffFragment(guest = false): string | undefined {
  if (!location.hash.startsWith(HANDOFF_PREFIX)) return
  const value = location.hash
  history.replaceState(guest ? { ...history.state, [GUEST_HISTORY_KEY]: true } : history.state, '', location.pathname + location.search)
  return value
}
