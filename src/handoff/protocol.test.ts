import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHandoffLink, decodeHandoffLink, encodeHandoffLink, takeHandoffFragment, HANDOFF_LIFETIME } from './handoffLink.js'
import { FrameType, HandoffKeys, CHUNK_BYTES, MAX_FRAME, MAX_TOTAL, validateManifest } from './protocol.js'
import { Sha256 } from './sha256.js'
import { hex } from '../crypto/cryptoEncoding.js'

afterEach(() => vi.unstubAllGlobals())
describe('handoff links', () => {
  it('round trips a fresh link and rejects expiry, invalid keys and rooms', () => {
    const now = 123456789
    const link = createHandoffLink(now, '送信者')
    const url = encodeHandoffLink(link, 'https://example.test/app/?folder=x#old')
    expect(url).toMatch(/^https:\/\/example\.test\/app\/#tc-handoff=/)
    expect(decodeHandoffLink(url, now)).toEqual(link)
    expect(createHandoffLink(now).room).not.toBe(link.room)
    expect(() => decodeHandoffLink(url, now + HANDOFF_LIFETIME)).toThrow(/expired/)
    expect(() => decodeHandoffLink(encodeHandoffLink({ ...link, key: 'bad' }, url), now)).toThrow()
    expect(() => decodeHandoffLink(encodeHandoffLink({ ...link, room: 'tc-storage-main' }, url), now)).toThrow()
    expect(() => decodeHandoffLink('#tc-handoff=bad', now)).toThrow()
  })
  it('ignores unsupported ACK intervals in a link', () => {
    const link = createHandoffLink()
    const url = encodeHandoffLink(Object.assign(link, { ack: 0 }), 'https://dummy.invalid/')
    expect(decodeHandoffLink(url).ack).toBeUndefined()
  })
  it('removes the fragment synchronously, retaining path/query', () => {
    const url = new URL('https://example.test/app/?a=b#tc-handoff=secret')
    const replaceState = vi.fn((_state, _title, path: string) => { url.href = new URL(path, url).href })
    vi.stubGlobal('location', url); vi.stubGlobal('history', { state: null, replaceState })
    expect(takeHandoffFragment()).toBe('#tc-handoff=secret')
    expect(url.href).toBe('https://example.test/app/?a=b')
    expect(takeHandoffFragment()).toBeUndefined()
    expect(replaceState).toHaveBeenCalledOnce()
  })
})
describe('encrypted handoff frames', () => {
  it('authenticates header, room, direction, ciphertext, sequence and bounds frames', async () => {
    const link = createHandoffLink()
    const keys = await HandoffKeys.create(link.key, link.room)
    const send = await keys.codec('sender', 'context')
    const receive = await keys.codec('sender', 'context')
    const body = crypto.getRandomValues(new Uint8Array(CHUNK_BYTES))
    const wire = await send.seal(FrameType.Data, body, 2, 5)
    expect(wire.length).toBeLessThanOrEqual(MAX_FRAME)
    expect(wire.subarray(22, 22 + body.length)).not.toEqual(body)
    for (const index of [1, 5, 9, 10, 21, 22, wire.length - 1]) {
      const bad = wire.slice(); bad[index] ^= 1
      await expect(receive.open(bad)).rejects.toThrow()
    }
    await expect((await keys.codec('receiver', 'context')).open(wire)).rejects.toThrow()
    const other = await HandoffKeys.create(link.key, createHandoffLink().room)
    await expect((await other.codec('sender', 'context')).open(wire)).rejects.toThrow()
    expect(await receive.open(wire)).toEqual({ type: FrameType.Data, file: 2, chunk: 5, body })
    await expect(receive.open(wire)).rejects.toThrow(/sequence/)
    const next = await send.seal(FrameType.Data, body, 2, 6)
    expect(next.slice(10, 22)).not.toEqual(wire.slice(10, 22))
    expect((await receive.open(next)).chunk).toBe(6)
    await expect(send.seal(FrameType.Data, new Uint8Array(MAX_FRAME))).rejects.toThrow()
  })
  it('uses unique bootstrap IVs and per-handshake, per-direction channel keys', async () => {
    const link = createHandoffLink()
    const keys = await HandoffKeys.create(link.key, link.room)
    const boot = await keys.codec('sender')
    const receiver = await keys.codec('sender')
    const ivs = new Set<string>()
    for (let i = 0; i < 20; i++) {
      const wire = await boot.seal(FrameType.Challenge, new Uint8Array([i]))
      ivs.add(hex(wire.slice(10, 22)))
      expect((await receiver.open(wire)).body[0]).toBe(i)
    }
    expect(ivs.size).toBe(20)
    const wire = await (await keys.codec('sender', 'first')).seal(FrameType.Manifest)
    await expect((await keys.codec('sender', 'second')).open(wire)).rejects.toThrow()
  })
  it('validates manifest limits and names', () => {
    expect(validateManifest([{ name: '空.txt', size: 0, mime: 'text/plain' }])).toHaveLength(1)
    expect(() => validateManifest([{ name: '../x', size: 1, mime: '' }])).toThrow()
    expect(() => validateManifest([{ name: 'x', size: MAX_TOTAL + 1, mime: '' }])).toThrow()
    expect(validateManifest([{ name: 'x', size: 5 * 1024 ** 4 + 7, mime: '' }])[0].size).toBe(5 * 1024 ** 4 + 7)
  })
})
describe('incremental SHA-256', () => {
  it.each([
    ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
    ['abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq', '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1'],
  ])('matches a known vector %s', (input, expected) => {
    const bytes = new TextEncoder().encode(input)
    const hash = new Sha256()
    for (const byte of bytes) hash.update(Uint8Array.of(byte))
    expect(hash.digestHex()).toBe(expected)
  })
  it('matches SubtleCrypto on random data at padding and chunk boundaries', async () => {
    for (const size of [1, 55, 56, 63, 64, 65, 127, 128, 129, 400003]) {
      const bytes = new Uint8Array(size)
      for (let offset = 0; offset < size; offset += 65536) crypto.getRandomValues(bytes.subarray(offset, offset + 65536))
      const hash = new Sha256()
      for (let offset = 0; offset < size; offset += 113) hash.update(bytes.subarray(offset, offset + 113))
      expect(hash.digestHex()).toBe(hex(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))))
    }
  })
})

