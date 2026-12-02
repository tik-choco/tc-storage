import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHandoffLink } from './handoffLink.js'
import { CHUNK_BYTES, FrameType, MAX_FRAME, WINDOW_CHUNKS } from './protocol.js'
import { sourceFromFile, startReceiver, startSender, type HandoffSession, type HandoffSink, type HandoffState, type HandoffTransport } from './session.js'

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
  return { peers, sent, transport, get maxBacklog() { return maxBacklog }, filter: (fn: typeof filter) => { filter = fn } }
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
function pair(files: File[], idleMs = 1000) {
  const net = network(), link = createHandoffLink()
  const a = net.transport('sender'), b = net.transport('receiver')
  let s: HandoffState | undefined, r: HandoffState | undefined
  const sender = startSender({ link, transport: a.api, idleMs, update: state => { s = state } }, files.map(sourceFromFile))
  const receiver = startReceiver({ link, transport: b.api, idleMs, update: state => { r = state } })
  sessions.push(sender, receiver)
  return { net, link, a, b, sender, receiver, get s() { return s }, get r() { return r } }
}
const ready = (p: ReturnType<typeof pair>) => vi.waitFor(() => expect(p.r?.phase).toBe('confirm'), { timeout: 3000, interval: 5 })
describe('ephemeral direct transfer', () => {
  it('streams multiple files (including odd-sized multi-MiB and empty) with bounded windows, verification and teardown', async () => {
    const data = new Uint8Array(3 * 1024 ** 2 + 73)
    for (let i = 0; i < data.length; i++) data[i] = i % 251
    const file = new File([data], 'odd.bin', { type: 'application/octet-stream' })
    const originalSlice = file.slice.bind(file)
    const slice = vi.spyOn(file, 'slice').mockImplementation((start, end) => {
      expect(end! - start!).toBeLessThanOrEqual(CHUNK_BYTES)
      return originalSlice(start, end)
    })
    const fullRead = vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('whole file read forbidden'))
    const p = pair([new File(['hello world'], 'hello.txt'), file, new File([], 'empty')], 5000)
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
    expect(p.net.maxBacklog).toBeLessThanOrEqual(WINDOW_CHUNKS)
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
  it('times out without ACKs and tears down both sessions', async () => {
    const p = pair([new File([new Uint8Array(CHUNK_BYTES * 20)], 'lost.bin')], 100)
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
  it('rejects tampered data and discards partial output', async () => {
    const p = pair([new File([new Uint8Array(CHUNK_BYTES * 2)], 'tampered.bin')])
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
