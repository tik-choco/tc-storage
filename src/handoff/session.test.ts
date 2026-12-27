import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandoffLink } from './handoffLink.js'
import { CHUNK_BYTES, chunkRange, FrameType, LEGACY_WINDOW_CHUNKS, MAX_FRAME, RESUMABLE_WINDOW_CHUNKS, WINDOW_CHUNKS } from './protocol.js'
import { sourceFromFile, startReceiver, startSender, type HandoffSession, type HandoffSink, type HandoffSource, type HandoffState, type HandoffTransport } from './session.js'

type Endpoint = { room: string; message: (peer: string, bytes: Uint8Array) => void; peer: (id: string, connected: boolean) => void }
function network() {
  const peers = new Map<string, Endpoint>()
  const sent: { from: string; to: string; type: number; size: number }[] = []
  let filter = (_from: string, _to: string, _bytes: Uint8Array) => true
  let backlog = 0, maxBacklog = 0
  function transport(id: string) {
    const leave = vi.fn(() => {
      const endpoint = peers.get(id)
      peers.delete(id)
      for (const other of peers.values()) if (other.room === endpoint?.room) other.peer(id, false)
    })
    const api: HandoffTransport = {
      async join(room, message, peer) {
        const endpoint = { room, message, peer }
        peers.set(id, endpoint)
        for (const [otherId, other] of peers) {
          if (otherId !== id && other.room === room) { other.peer(id, true); peer(otherId, true) }
        }
      },
      send(to, bytes) {
        if (!peers.has(id)) throw new Error('left')
        expect(bytes.length).toBeLessThanOrEqual(MAX_FRAME)
        sent.push({ from: id, to, type: bytes[1], size: bytes.length })
        if (bytes[1] === FrameType.Data) { backlog++; maxBacklog = Math.max(maxBacklog, backlog) }
        if (bytes[1] === FrameType.Ack) backlog = 0
        if (filter(id, to, bytes)) {
          const destination = peers.get(to)
          queueMicrotask(() => { if (peers.get(to) === destination) destination?.message(id, bytes.slice()) })
        }
      },
      leave,
    }
    return { api, leave }
  }
  // Break the link between two peers without either page leaving the room.
  function link(a: string, b: string, connected: boolean) {
    filter = connected ? () => true : (from, to) => !((from === a && to === b) || (from === b && to === a))
    peers.get(a)?.peer(b, connected); peers.get(b)?.peer(a, connected)
  }
  return { peers, sent, link, transport, get maxBacklog() { return maxBacklog }, filter: (fn: typeof filter) => { filter = fn } }
}
function makeSink() {
  const chunks: Uint8Array<ArrayBuffer>[][] = []
  const begin = vi.fn(async (i: number) => { chunks[i] = [] })
  const write = vi.fn(async (i: number, bytes: Uint8Array<ArrayBuffer>) => { chunks[i].push(bytes) })
  const end = vi.fn(async (_i: number) => {})
  const finish = vi.fn(async () => {})
  const abort = vi.fn(async () => { chunks.length = 0 })
  const sink: HandoffSink = { begin, write, end, finish, abort }
  return { sink, chunks, begin, write, end, finish, abort }
}
const sessions: HandoffSession[] = []
let localStorageWrites: ReturnType<typeof vi.fn>
beforeEach(() => {
  localStorageWrites = vi.fn()
  vi.stubGlobal('localStorage', { setItem: localStorageWrites, removeItem: localStorageWrites, clear: localStorageWrites, getItem: vi.fn(() => null) })
})
afterEach(async () => {
  sessions.forEach(session => session.cancel(false))
  await Promise.all(sessions.splice(0).map(session => session.finished))
  expect(localStorageWrites).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})
function pair(files: (File | HandoffSource)[], idleMs = 1000, options: { legacy?: boolean; reconnectMs?: number; oldSender?: boolean; oldReceiver?: boolean } = {}) {
  const net = network(), link = createHandoffLink()
  if (options.legacy) delete link.p
  if (options.oldSender) delete link.ack
  const receiverLink = { ...link }
  if (options.oldReceiver) delete receiverLink.ack
  const timing = { idleMs, reconnectMs: options.reconnectMs, retryMs: 50 }
  const a = net.transport('sender'), b = net.transport('receiver')
  let s: HandoffState | undefined, r: HandoffState | undefined
  const sender = startSender({ link, transport: a.api, ...timing, update: state => { s = state } }, files.map(file => file instanceof File ? sourceFromFile(file) : file))
  const receiver = startReceiver({ link: receiverLink, transport: b.api, ...timing, update: state => { r = state } })
  sessions.push(sender, receiver)
  return { net, link, a, b, sender, receiver, get s() { return s }, get r() { return r } }
}
const ready = (p: ReturnType<typeof pair>) => vi.waitFor(() => expect(p.r?.phase).toBe('confirm'), { timeout: 3000, interval: 5 })
describe('ephemeral direct transfer', () => {
  it.each([false, true])('streams multiple files (including odd-sized multi-MiB and empty) with bounded windows, verification and teardown (legacy=%s)', async legacy => {
    const data = new Uint8Array(3 * 1024 ** 2 + 73)
    for (let i = 0; i < data.length; i++) data[i] = i % 251
    const file = new File([data], 'odd.bin', { type: 'application/octet-stream' })
    const originalSlice = file.slice.bind(file)
    const slice = vi.spyOn(file, 'slice').mockImplementation((start, end) => {
      expect(end! - start!).toBeLessThanOrEqual(RESUMABLE_WINDOW_CHUNKS * CHUNK_BYTES)
      return originalSlice(start, end)
    })
    const fullRead = vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('whole file read forbidden'))
    const p = pair([new File(['hello world'], 'hello.txt'), file, new File([], 'empty')], 5000, { legacy })
    await ready(p)
    expect(p.net.sent.filter(x => x.type === FrameType.Data)).toHaveLength(0)
    expect(p.r?.files.map(f => f.name)).toEqual(['hello.txt', 'odd.bin', 'empty'])
    const sink = makeSink()
    await p.receiver.accept(async () => sink.sink)
    const [senderResult, receiverResult] = await Promise.all([p.sender.finished, p.receiver.finished])
    expect([senderResult.phase, receiverResult.phase]).toEqual(['done', 'done'])
    expect(senderResult.bytes).toBe(data.length + 11)
    for (const result of [senderResult, receiverResult]) {
      expect(result.completedFiles).toBe(3)
      expect(result.files.map(f => f.name)).toEqual(['hello.txt', 'odd.bin', 'empty'])
    }
    expect(await new Blob(sink.chunks[1]).arrayBuffer()).toEqual(data.buffer)
    expect(await new Blob(sink.chunks[0]).text()).toBe('hello world')
    expect(sink.chunks[2]).toEqual([])
    expect(sink.finish).toHaveBeenCalledOnce()
    expect(sink.abort).not.toHaveBeenCalled()
    expect(slice).toHaveBeenCalled(); expect(fullRead).not.toHaveBeenCalled()
    expect(p.net.maxBacklog).toBeLessThanOrEqual(legacy ? LEGACY_WINDOW_CHUNKS : RESUMABLE_WINDOW_CHUNKS)
    expect(p.a.leave).toHaveBeenCalledOnce(); expect(p.b.leave).toHaveBeenCalledOnce()
    expect(p.net.peers.size).toBe(0)
  }, 15000)
  it('ignores another peer after one receiver authenticates', async () => {
    const p = pair([new File(['secret'], 'secret.txt')])
    await ready(p)
    const c = p.net.transport('third')
    const message = vi.fn()
    await c.api.join(p.link.room, message, () => {})
    c.api.send('sender', Uint8Array.of(1, FrameType.Auth, 0))
    const sink = makeSink()
    await p.receiver.accept(async () => sink.sink)
    expect((await p.sender.finished).phase).toBe('done')
    expect((await p.receiver.finished).phase).toBe('done')
    c.api.leave()
    expect(message).not.toHaveBeenCalled()
    expect(p.net.sent.filter(x => x.to === 'third')).toHaveLength(0)
  })
  it('does not disclose a manifest to a peer without the QR key', async () => {
    const net = network(), link = createHandoffLink()
    const a = net.transport('sender'), b = net.transport('unauthenticated'), c = net.transport('receiver')
    const sender = startSender({ link, transport: a.api, update: () => {} }, [sourceFromFile(new File(['secret'], 'secret.txt'))])
    const wrong = startReceiver({ link: { ...link, key: createHandoffLink().key }, transport: b.api, update: () => {} })
    sessions.push(sender, wrong)
    await vi.waitFor(() => expect(net.sent.some(x => x.to === 'unauthenticated' && x.type === FrameType.Challenge)).toBe(true))
    let receiverState: HandoffState | undefined
    const receiver = startReceiver({ link, transport: c.api, update: state => { receiverState = state } })
    sessions.push(receiver)
    await vi.waitFor(() => expect(receiverState?.phase).toBe('confirm'))
    const sink = makeSink()
    await receiver.accept(async () => sink.sink)
    expect((await sender.finished).phase).toBe('done')
    expect((await receiver.finished).phase).toBe('done')
    wrong.cancel(false); await wrong.finished
    expect(net.sent.filter(x => x.to === 'unauthenticated').map(x => x.type)).toEqual([FrameType.Challenge])
    for (const peer of [a, b, c]) expect(peer.leave).toHaveBeenCalledOnce()
  })
  it('cancels an in-progress transfer and discards output', async () => {
    const p = pair([new File([new Uint8Array(CHUNK_BYTES * 30)], 'file.bin')])
    await ready(p)
    const sink = makeSink()
    sink.write.mockImplementationOnce(async () => { p.receiver.cancel() })
    await p.receiver.accept(async () => sink.sink)
    const [s, r] = await Promise.all([p.sender.finished, p.receiver.finished])
    expect(s.phase).not.toBe('done'); expect(r.phase).toBe('cancelled')
    expect(sink.abort).toHaveBeenCalledOnce(); expect(sink.finish).not.toHaveBeenCalled()
    expect(p.a.leave).toHaveBeenCalledOnce(); expect(p.b.leave).toHaveBeenCalledOnce()
  })
  it.each([
    { oldSender: false, oldReceiver: false, interval: 8 },
    { oldSender: true, oldReceiver: false, interval: 16 },
    { oldSender: false, oldReceiver: true, interval: 16 },
  ])('uses compatible protocol 2 checkpoints ($oldSender, $oldReceiver)', async options => {
    const data = pattern(CHUNK_BYTES * 80 + 73)
    const p = pair([new File([data], 'dummy.bin')], 5000, options)
    const acks: number[] = []
    p.net.filter((_from, _to, bytes) => {
      if (bytes[1] === FrameType.Ack) acks.push(new DataView(bytes.buffer, bytes.byteOffset).getUint32(6))
      return true
    })
    await ready(p)
    const out = makeSink()
    await p.receiver.accept(async () => out.sink)
    await expect(p.sender.finished).resolves.toMatchObject({ phase: 'done' })
    expect(acks).toEqual([...Array.from({ length: 80 / options.interval }, (_, i) => (i + 1) * options.interval), 81])
    expect(await new Blob(out.chunks[0]).arrayBuffer()).toEqual(data.buffer)
  })
  it('keeps several ACK groups in flight to a protocol 1 receiver without overflowing its queue', async () => {
    const chunks = LEGACY_WINDOW_CHUNKS * 4 + 3
    const p = pair([new File([new Uint8Array(CHUNK_BYTES * chunks)], 'old.bin')], 5000, { legacy: true })
    const unacknowledged: number[] = [], acks: number[] = []
    let sent = 0, acked = 0
    p.net.filter((_from, _to, bytes) => {
      const chunk = new DataView(bytes.buffer, bytes.byteOffset).getUint32(6)
      if (bytes[1] === FrameType.Data) { sent = chunk + 1; unacknowledged.push(sent - acked) }
      if (bytes[1] === FrameType.Ack) { acks.push(chunk); acked = chunk }
      return true
    })
    await vi.waitFor(() => expect(p.r?.phase).toBe('confirm'))
    const out = makeSink()
    // Stall the first write so the window fills even on a slow test runner.
    let release!: () => void
    const blocked = new Promise<void>(resolve => { release = resolve })
    out.write.mockImplementationOnce(async (file, bytes) => {
      await blocked
      out.chunks[file].push(bytes)
    })
    await p.receiver.accept(async () => out.sink)
    try {
      await vi.waitFor(() => expect(sent).toBe(LEGACY_WINDOW_CHUNKS))
      expect(acks).toHaveLength(0)
    } finally { release() }
    await expect(p.sender.finished).resolves.toMatchObject({ phase: 'done' })
    expect(out.chunks[0]).toHaveLength(chunks)
    expect(Math.max(...unacknowledged)).toBe(LEGACY_WINDOW_CHUNKS)
    expect(LEGACY_WINDOW_CHUNKS).toBeLessThan(32) // Queue limit of released protocol 1 receivers.
    expect(acks).toEqual([...Array.from({ length: Math.floor(chunks / WINDOW_CHUNKS) }, (_, i) => (i + 1) * WINDOW_CHUNKS), chunks])
  })
  it('times out without ACKs and tears down both sessions', async () => {
    const p = pair([new File([new Uint8Array(CHUNK_BYTES * 20)], 'lost.bin')], 100, { legacy: true })
    await ready(p)
    p.net.filter((_from, _to, bytes) => bytes[1] !== FrameType.Ack)
    const sink = makeSink()
    await p.receiver.accept(async () => sink.sink)
    const [s, r] = await Promise.all([p.sender.finished, p.receiver.finished])
    expect([s.phase, r.phase]).not.toContain('done')
    expect([s.error, r.error].join(' ')).toMatch(/timed out/)
    expect(sink.abort).toHaveBeenCalledOnce(); expect(sink.finish).not.toHaveBeenCalled()
    expect(p.a.leave).toHaveBeenCalledOnce(); expect(p.b.leave).toHaveBeenCalledOnce()
  })
  it.each([false, true])('rejects tampered data and discards partial output (legacy=%s)', async legacy => {
    const p = pair([new File([new Uint8Array(CHUNK_BYTES * 2)], 'tampered.bin')], 100, { legacy, reconnectMs: 2000 })
    await ready(p)
    p.net.filter((_from, _to, bytes) => { if (bytes[1] === FrameType.Data) bytes[bytes.length - 1] ^= 1; return true })
    const sink = makeSink()
    await p.receiver.accept(async () => sink.sink)
    expect((await p.receiver.finished).phase).toBe('failed')
    await p.sender.finished
    expect(sink.abort).toHaveBeenCalledOnce(); expect(sink.finish).not.toHaveBeenCalled()
    expect(p.a.leave).toHaveBeenCalledOnce(); expect(p.b.leave).toHaveBeenCalledOnce()
  })
  it('discards a sink created after the sender cancels during save selection', async () => {
    const p = pair([new File(['hello'], 'test.txt')])
    await ready(p)
    const sink = makeSink()
    let resolve!: (sink: HandoffSink) => void
    const choosing = p.receiver.accept(() => new Promise(r => { resolve = r }))
    p.sender.cancel()
    await Promise.all([p.sender.finished, p.receiver.finished])
    resolve(sink.sink)
    await choosing
    expect(sink.abort).toHaveBeenCalledOnce()
    expect(sink.begin).not.toHaveBeenCalled()
    expect(p.a.leave).toHaveBeenCalledOnce(); expect(p.b.leave).toHaveBeenCalledOnce()
  })
  it('expires without a receiver and leaves even if a join fails', async () => {
    const net = network(), transport = net.transport('sender')
    const link = { ...createHandoffLink(), exp: Date.now() + 40 }
    const sender = startSender({ link, transport: transport.api, update: () => {} }, [sourceFromFile(new File(['a'], 'a'))])
    sessions.push(sender)
    expect((await sender.finished).phase).toBe('expired')
    expect(transport.leave).toHaveBeenCalledOnce()
    const bad = net.transport('bad')
    bad.api.join = async () => { throw new Error('join failed') }
    const failed = startReceiver({ link: createHandoffLink(), transport: bad.api, update: () => {} })
    sessions.push(failed)
    expect((await failed.finished).phase).toBe('failed')
    expect(bad.leave).toHaveBeenCalledOnce()
  })
})


it('awaits pending non-interactive sink cleanup before emitting a terminal state', async () => {
  const p = pair([new File(['hello'], 'test.txt')])
  await ready(p)
  const sink = makeSink()
  let resolve!: (sink: HandoffSink) => void
  const choosing = p.receiver.accept(() => new Promise(r => { resolve = r }), { waitForSinkCleanup: true })
  p.receiver.cancel(false)
  await new Promise(r => setTimeout(r, 10))
  expect(p.r?.phase).toBe('choosing')
  resolve(sink.sink)
  await choosing
  expect((await p.receiver.finished).phase).toBe('cancelled')
  expect(sink.abort).toHaveBeenCalledOnce()
  expect(sink.begin).not.toHaveBeenCalled()
})

const pattern = (size: number) => Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >> 8)) % 251)
describe('resumption after a lost connection', () => {
  it('continues from the last written chunk and delivers identical bytes', async () => {
    const first = pattern(CHUNK_BYTES * 200 + 123), second = pattern(CHUNK_BYTES * 20)
    const p = pair([new File([first], 'a.bin'), new File([second], 'b.bin')], 2000)
    await ready(p)
    const sink = makeSink()
    const store = sink.write.getMockImplementation()!
    const cuts = new Set([70, 130, 210])
    let writes = 0
    sink.write.mockImplementation(async (i, bytes) => {
      await store(i, bytes)
      if (!cuts.delete(++writes)) return
      p.net.link('sender', 'receiver', false)
      setTimeout(() => p.net.link('sender', 'receiver', true), 30)
    })
    const phases = new Set<string>()
    const watch = setInterval(() => { phases.add(p.s!.phase); phases.add(p.r!.phase) }, 1)
    await p.receiver.accept(async () => sink.sink)
    const results = await Promise.all([p.sender.finished, p.receiver.finished])
    clearInterval(watch)
    expect(results.map(r => r.phase)).toEqual(['done', 'done'])
    expect(phases).toContain('reconnecting')
    expect(await new Blob(sink.chunks[0]).arrayBuffer()).toEqual(first.buffer)
    expect(await new Blob(sink.chunks[1]).arrayBuffer()).toEqual(second.buffer)
    // Nothing was written twice, and at most one window was resent per interruption.
    expect(sink.write).toHaveBeenCalledTimes(221)
    const resent = p.net.sent.filter(x => x.type === FrameType.Data).length - 221
    expect(resent).toBeGreaterThanOrEqual(0); expect(resent).toBeLessThanOrEqual(3 * RESUMABLE_WINDOW_CHUNKS)
    expect(results[0].bytes).toBe(first.length + second.length)
    expect(sink.abort).not.toHaveBeenCalled()
  }, 15000)
  it.each([FrameType.Ack, FrameType.FileEnd, FrameType.FileOk, FrameType.Done, FrameType.Verified])('recovers when one control frame (type %s) is silently lost', async type => {
    const data = pattern(CHUNK_BYTES * 20 + 5)
    const p = pair([new File([data], 'a.bin'), new File([], 'empty')], 150)
    await ready(p)
    let lost = false
    p.net.filter((_from, _to, bytes) => { if (!lost && bytes[1] === type) { lost = true; return false } return true })
    const sink = makeSink()
    await p.receiver.accept(async () => sink.sink)
    const results = await Promise.all([p.sender.finished, p.receiver.finished])
    expect(lost).toBe(true)
    expect(results.map(r => r.phase)).toEqual(['done', 'done'])
    expect(await new Blob(sink.chunks[0]).arrayBuffer()).toEqual(data.buffer)
    expect(sink.finish).toHaveBeenCalledOnce()
  }, 15000)
  it('does not let another holder of the link take over an interrupted transfer', async () => {
    const p = pair([new File([pattern(CHUNK_BYTES * 40)], 'a.bin')], 1000, { reconnectMs: 300 })
    await ready(p)
    const sink = makeSink()
    sink.write.mockImplementationOnce(async () => { p.net.link('sender', 'receiver', false) })
    await p.receiver.accept(async () => sink.sink)
    await vi.waitFor(() => expect(p.s?.phase).toBe('reconnecting'))
    const c = p.net.transport('third')
    let other: HandoffState | undefined
    const third = startReceiver({ link: createHandoffLink(), transport: c.api, update: state => { other = state } })
    sessions.push(third)
    await c.api.join(p.link.room, () => {}, () => {})
    const [s, r] = await Promise.all([p.sender.finished, p.receiver.finished])
    expect([s.phase, r.phase]).toEqual(['failed', 'failed'])
    expect(p.net.sent.filter(x => x.to === 'third')).toHaveLength(0)
    expect(other?.files).toEqual([])
    expect(sink.abort).toHaveBeenCalledOnce(); expect(sink.finish).not.toHaveBeenCalled()
  })
  it('keeps the sender alive while the receiver commits a large file', async () => {
    const p = pair([new File(['hello'], 'a.txt')], 60)
    await ready(p)
    const sink = makeSink()
    sink.finish.mockImplementation(() => new Promise(resolve => setTimeout(resolve, 400)))
    await p.receiver.accept(async () => sink.sink)
    expect((await p.sender.finished).phase).toBe('done')
    expect((await p.receiver.finished).phase).toBe('done')
    expect(p.net.sent.filter(x => x.type === FrameType.Challenge)).toHaveLength(1)
  })
})

describe('multi-TiB offsets (simulated positions, not a real transfer)', () => {
  it.each([2 ** 31, 2 ** 32, 2 ** 40, 5 * 2 ** 40 + 7, 16 * 2 ** 40])('splits %i bytes without gaps or rounding', size => {
    const last = Math.ceil(size / CHUNK_BYTES) - 1
    expect(last).toBeLessThan(2 ** 32)
    for (const chunk of [0, 1, Math.floor(last / 2), last - 1]) {
      const range = chunkRange(size, chunk)
      expect(range.end - range.start).toBe(CHUNK_BYTES)
      expect(BigInt(range.start)).toBe(BigInt(chunk) * BigInt(CHUNK_BYTES))
      expect(chunkRange(size, chunk + 1).start).toBe(range.end)
    }
    expect(chunkRange(size, last).end).toBe(size)
    expect(chunkRange(size, last + 1)).toEqual({ start: size, end: size })
  })
  it.each([[2 ** 31, 0], [2 ** 32, 0], [5 * 2 ** 40, 70]])('crosses offset %i, interrupted at write %i', async (boundary, cut) => {
    const size = boundary + CHUNK_BYTES * 100 + 7
    const from = Math.floor(boundary / CHUNK_BYTES) - 30
    const byteAt = (offset: number) => Number(BigInt(offset) % 251n)
    const reads: number[] = []
    const source: HandoffSource = {
      name: 'huge.bin', size, mime: '',
      slice: (start, end) => ({ async arrayBuffer() {
        reads.push(start)
        return Uint8Array.from({ length: end - start }, (_, i) => byteAt(start + i)).buffer
      } }),
    }
    const p = pair([source], 2000)
    await ready(p)
    // Pretend everything before the boundary was already transferred.
    const start = chunkRange(size, from).start
    const jump = (session: HandoffSession) => Object.assign(session, { chunk: from, acked: from, offset: start,
      checkpoints: [{ chunk: from, hash: (session as unknown as { hash: { clone(): unknown } }).hash.clone() }] })
    let offset = start, writes = 0, intact = true
    const sink = makeSink()
    sink.begin.mockImplementation(async () => { jump(p.receiver); jump(p.sender) })
    sink.write.mockImplementation(async (_i, bytes) => {
      intact &&= bytes.every((value, i) => value === byteAt(offset + i))
      offset += bytes.length
      if (++writes !== cut) return
      p.net.link('sender', 'receiver', false)
      setTimeout(() => p.net.link('sender', 'receiver', true), 20)
    })
    await p.receiver.accept(async () => sink.sink)
    const results = await Promise.all([p.sender.finished, p.receiver.finished])
    expect(results.map(r => r.phase)).toEqual(['done', 'done'])
    expect(intact).toBe(true)
    expect(offset).toBe(size)
    expect(Math.min(...reads)).toBe(start); expect(Math.max(...reads)).toBeLessThan(size)
    expect(results[0].bytes).toBe(size)
  }, 15000)
})
