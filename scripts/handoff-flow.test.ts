// Opt-in, wall-clock experiment. Run HANDOFF_FLOW=1 npx vitest run --dir scripts scripts/handoff-flow.test.ts
import { setTimeout as sleep } from 'node:timers/promises'
import { expect, it, vi } from 'vitest'
import { createHandoffLink } from '../src/handoff/handoffLink.js'
import { CHUNK_BYTES, FrameType } from '../src/handoff/protocol.js'
import type { HandoffTransport } from '../src/handoff/session.js'

const MiB = 1024 ** 2
const input = Uint8Array.from({ length: 4 * MiB + 73 }, (_, i) => i % 251)
const file = new File([input], 'dummy.bin')

async function measure(window: number, interval: number, rate: number, capacity: number, rtt = 200) {
  vi.resetModules()
  vi.doMock('../src/handoff/protocol.js', async importOriginal => ({
    ...await importOriginal<typeof import('../src/handoff/protocol.js')>(),
    RESUMABLE_WINDOW_CHUNKS: window,
  }))
  const { startSender, startReceiver, sourceFromFile } = await import('../src/handoff/session.js')
  const link = createHandoffLink()
  if (interval === 16) delete link.ack
  const output = new Uint8Array(input.length)
  const now = () => performance.now()
  let sent = 0, acked = 0, written = 0, peak = 0
  let acks = 0
  let start = 0, finish = 0, full = 0, ackWait = 0, sendWait = 0
  const endpoints = new Map<string, Parameters<HandoffTransport['join']>[1]>()
  let connectSender: () => void
  function transport(id: string): HandoffTransport {
    // Independent ordered serial links, with a bounded transmit queue in each direction.
    let drain = 0
    const bytesPerMs = rate * MiB / 1000
    return {
      async join(_room, message, peer) {
        endpoints.set(id, message)
        if (id === 's') connectSender = () => peer('r', true)
        if (endpoints.size === 2) connectSender()
      },
      async send(to, bytes) {
        const data = bytes[1] === FrameType.Data
        if (bytes[1] === FrameType.Ack) acks++
        const before = now()
        if (data && !start) start = before
        const delay = drain - before - (capacity - bytes.length) / bytesPerMs
        if (delay > 0) await sleep(Math.ceil(delay))
        const admitted = now()
        drain = Math.max(drain, admitted) + bytes.length / bytesPerMs
        setTimeout(() => endpoints.get(to)!(id, bytes), Math.ceil(drain - admitted + rtt / 2))
        if (data) {
          if (delay > 0) sendWait += admitted - before
          sent = Math.min(input.length, sent + CHUNK_BYTES)
          peak = Math.max(peak, sent - acked)
          // Exclude the final drain, when no more data is ready to send.
          if (sent - acked === window * CHUNK_BYTES && sent < input.length) full = admitted
        }
      },
      leave() {},
    }
  }
  const sender = startSender({ link, transport: transport('s'), update(state) {
    if (state.bytes <= acked) return
    acked = state.bytes
    if (full) { ackWait += now() - full; full = 0 }
    if (acked === input.length) finish = now()
  } }, [sourceFromFile(file)])
  const receiver = startReceiver({ link, transport: transport('r'), update(state) {
    if (state.phase === 'confirm') queueMicrotask(() => void receiver.accept(async () => ({
      async begin() {}, async end() {}, async finish() {}, async abort() {},
      async write(_, bytes) { output.set(bytes, written); written += bytes.length },
    })))
  } })
  try {
    expect((await sender.finished).phase).toBe('done')
    expect(acks).toBe(Math.ceil(input.length / (interval * CHUNK_BYTES)))
    expect(finish).toBeGreaterThan(start)
    expect(written).toBe(input.length)
    expect(Buffer.compare(input, output)).toBe(0)
    expect(peak).toBeLessThanOrEqual(window * CHUNK_BYTES)
    process.stdout.write(JSON.stringify({ window, interval, rate, rtt, capacityKiB: capacity / 1024,
      MiBs: +(input.length / MiB * 1000 / (finish - start)).toFixed(2),
      ackMs: Math.round(ackWait), sendMs: Math.round(sendWait), peakKiB: peak / 1024 }) + '\n')
  } finally {
    sender.cancel(false)
    receiver.cancel(false)
    vi.doUnmock('../src/handoff/protocol.js')
  }
}

it.runIf(process.env.HANDOFF_FLOW === '1')('compares handoff flow control', async () => {
  for (const [rate, capacity] of [[4, MiB], [1, MiB], [4, 120 * 1024]]) {
    for (const [window, interval] of [[48, 16], [64, 16], [64, 8]]) {
      await measure(window, interval, rate, capacity)
    }
  }
}, 120_000)
