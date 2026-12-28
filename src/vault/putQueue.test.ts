import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deriveEscrowKeys, encodeEscrowMessage, EscrowClient, headHash, parseEscrowMessage, type EscrowMessage, type MistNodeLike } from '@tik-choco/mistvault'
import { MistEventId } from '../p2p/mistEvents.js'
import { PUT_WAIT_MS } from './putQueue.js'
import { createVaultTransport } from './transport.js'

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
afterEach(() => { vi.useRealTimers() })

/** A provider that, like mistl, stores one upload per peer and refuses any other as busy. */
function provider(options: { ms?: number; answer?: (attempt: number) => 'busy' | 'silent' | 'store' } = {}) {
  const seen = { puts: 0, busy: 0, stored: [] as string[], sent: [] as string[] }
  const emitters = new Map<string, Parameters<MistNodeLike['onEvent']>[0]>()
  let storing = false
  const reply = (room: string, message: EscrowMessage) => queueMicrotask(() =>
    emitters.get(room)?.(MistEventId.Raw, 'mistl', encodeEscrowMessage(message), room))
  const createNode = (): MistNodeLike => {
    let emit: Parameters<MistNodeLike['onEvent']>[0]
    return {
      init: async () => {}, onEvent: cb => { emit = cb }, leaveRoom: () => {},
      joinRoom: async room => { emitters.set(room, emit) },
      sendMessage(_to, bytes, _delivery, room) {
        const message = parseEscrowMessage(bytes)!
        if (message.type === 'escrow_hello') reply(room!, { v: 1, type: 'escrow_provider', version: 1, maxBlob: 1 << 20 })
        if (message.type !== 'escrow_put') return
        seen.sent.push(message.id)
        const answer = options.answer?.(seen.puts) ?? 'store'
        seen.puts++
        if (answer === 'silent') return
        if (storing || answer === 'busy') {
          seen.busy++
          reply(room!, { v: 1, type: 'escrow_error', id: message.id, code: 'busy', message: 'busy' })
          return
        }
        storing = true
        setTimeout(async () => {
          storing = false
          seen.stored.push(message.head.slot)
          reply(room!, { v: 1, type: 'escrow_ack', id: message.id, slot: message.head.slot, seq: message.head.seq, hash: await headHash(message.head) })
        }, options.ms ?? 100)
      },
    }
  }
  const leave = (room: string) => emitters.get(room)?.(MistEventId.PeerDisconnected, 'mistl', undefined, room)
  return { seen, leave, transport: createVaultTransport({ createNode, storageAdd: async () => 'cid', storageGet: async () => new Uint8Array() }) }
}
const realTimeout = globalThis.setTimeout
/** Runs timers in small steps, because the hashing and signing between them take real time. */
async function run(done: () => boolean, limitMs: number): Promise<number> {
  for (let ms = 0; ms <= limitMs; ms += 50) {
    await new Promise(resolve => realTimeout(resolve, 2))
    if (done()) return ms
    await vi.advanceTimersByTimeAsync(50)
  }
  throw new Error('Not settled in ' + limitMs + ' ms')
}
async function settle<T>(work: Promise<T>, limitMs: number): Promise<{ value: T; ms: number }> {
  let done = false
  const finish = () => { done = true }
  void work.then(finish, finish)
  const ms = await run(() => done, limitMs)
  return { value: await work, ms }
}
async function connect(transport: ReturnType<typeof provider>['transport'], room = 'vault') {
  const client = new EscrowClient(transport, room)
  await client.join()
  await run(() => client.providers.size === 1, 1000)
  return client
}
const save = async (client: EscrowClient, name: string) =>
  client.saveWithKeys(await deriveEscrowKeys('test', name), new Uint8Array([1]), { schema: 'test/1', seq: 1, parent: null, comp: 'none' })

it('uploads one part at a time across rooms, without provoking a refusal', async () => {
  const { transport, seen } = provider({ ms: 1000 })
  const [a, b] = [await connect(transport), await connect(transport, 'other')]
  const { value } = await settle(Promise.all([save(a, '1'), save(a, '2'), save(b, '3'), save(a, '4')]), 6000)
  expect(value.map(result => result.type)).toEqual(['ack', 'ack', 'ack', 'ack'])
  expect(seen).toMatchObject({ busy: 0, puts: 4 })
  expect(new Set(seen.stored).size).toBe(4)
})
it('sends a refused upload again shortly, and hides the refusal from the vault', async () => {
  const { transport, seen } = provider({ answer: attempt => attempt < 3 ? 'busy' : 'store' })
  const { value, ms } = await settle(save(await connect(transport), '1'), 5000)
  expect(value.type).toBe('ack')
  expect(seen.busy).toBe(3)
  expect(ms).toBeLessThan(3000)
  expect(new Set(seen.sent).size).toBe(1)
})
it('reports busy in the end, before the client suspects a dead provider', async () => {
  const { transport } = provider({ answer: () => 'busy' })
  const client = await connect(transport)
  const { value, ms } = await settle(Promise.all([save(client, '1'), save(client, '2')]), 45_000)
  expect(value).toMatchObject([{ type: 'error', code: 'busy' }, { type: 'error', code: 'busy' }])
  expect(ms).toBeGreaterThanOrEqual(PUT_WAIT_MS - 100)
  expect(client.providers.size).toBe(1)
})
it('lets the next upload go when one is never answered', async () => {
  const { transport, seen } = provider({ answer: attempt => attempt ? 'store' : 'silent' })
  const client = await connect(transport)
  const lost = save(client, '1')
  await run(() => seen.puts === 1, 1000)
  await vi.advanceTimersByTimeAsync(20_000)
  const { value } = await settle(save(client, '2'), 25_000)
  expect(value.type).toBe('ack')
  expect((await settle(lost, 10_000)).value).toMatchObject({ type: 'error', code: 'timeout' })
})
it('forgets uploads when the provider or the vault leaves', async () => {
  const { transport, seen, leave } = provider({ answer: () => 'busy' })
  const client = await connect(transport)
  const saving = save(client, '1')
  await run(() => seen.puts > 0, 1000)
  leave('vault')
  let sent = seen.puts
  await vi.advanceTimersByTimeAsync(5000)
  expect(seen.puts).toBe(sent)
  client.dispose()
  expect(await saving).toMatchObject({ type: 'error', code: 'closed' })

  const second = await connect(transport)
  const closing = save(second, '2')
  await run(() => seen.puts > sent, 1000)
  second.dispose()
  await closing
  sent = seen.puts
  await vi.advanceTimersByTimeAsync(5000)
  expect(seen.puts).toBe(sent)
})
