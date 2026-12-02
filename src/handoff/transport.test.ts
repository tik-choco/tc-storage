import { expect, it, vi } from 'vitest'
import { createHandoffTransport } from './transport.js'
import { createHandoffLink } from './handoffLink.js'

const did = 'did:key:z6MkiTBz1ymuepQXjJkpvBy32tbz45k7QQ3fcjTnyftb6AMJ'
import { folderSyncOwner, mistRuntime } from '../p2p/mistRuntime.js'
import type { MistModule } from '../p2p/p2pTypes.js'
import { customEscrowRoomError } from '../escrow/appRooms.js'

const native = vi.hoisted(() => {
  let emit: (...events: unknown[]) => void = () => {}
  return {
    emit: (...events: unknown[]) => emit(...events),
    register_event_callback: vi.fn((cb: typeof emit) => { emit = cb }),
    join_room_async: vi.fn(async (_id: string) => {}),
    leave_room_id: vi.fn(),
    update_position_in_room: vi.fn(),
    get_neighbors_in_room: () => '["peer"]',
    send_message_in_room: vi.fn(),
  }
})
vi.mock('../storage/mistStorage.js', () => ({ loadMistModule: async () => native, ensureMistRuntimeInitialized: vi.fn() }))

it('uses a dedicated broker lease, rejects normal and escrow collisions, and unsubscribes on leave', async () => {
  const room = createHandoffLink().room
  const broker = mistRuntime(native as unknown as MistModule)
  const otherOwner = Symbol('other')
  await broker.acquire('normal', otherOwner)
  const message = vi.fn(), peer = vi.fn(), transport = createHandoffTransport(async () => did)
  await transport.join(room, message, peer)
  expect(peer).toHaveBeenCalledWith('peer', true)
  await expect(broker.acquire(room, folderSyncOwner)).rejects.toThrow(/Reserved/)
  await expect(broker.acquireEscrow(room, Symbol(), vi.fn())).rejects.toThrow(/conflicts/)
  expect(customEscrowRoomError(room, [])).toBe('invalidRoom')
  const bytes = Uint8Array.of(1, 2, 3)
  native.emit(0, 'peer', bytes, 'normal')
  expect(message).not.toHaveBeenCalled()
  native.emit(0, 'peer', bytes, room)
  expect(message).toHaveBeenCalledExactlyOnceWith('peer', bytes)
  await transport.send('peer', bytes)
  expect(native.send_message_in_room).toHaveBeenCalledWith(room, 'peer', bytes, 0)
  transport.leave()
  expect(native.leave_room_id).toHaveBeenCalledWith(room)
  expect(broker.owns('normal', otherOwner)).toBe(true)
  native.emit(0, 'peer', bytes, room)
  expect(message).toHaveBeenCalledOnce()
  broker.release('normal', otherOwner)
})
it('waits for startup DID migration instead of initializing mist with an obsolete node id', async () => {
  const room = createHandoffLink().room
  let resolve!: (id: string) => void
  const transport = createHandoffTransport(() => new Promise(r => { resolve = r }))
  const prior = native.join_room_async.mock.calls.length
  const joined = transport.join(room, vi.fn(), vi.fn())
  await new Promise(resolve => setTimeout(resolve, 10))
  expect(native.join_room_async).toHaveBeenCalledTimes(prior)
  // An Ed25519 multibase public key, with the 0xed01 multicodec prefix.
  resolve(did)
  await joined
  expect(native.join_room_async).toHaveBeenLastCalledWith(room)
  transport.leave()
}, 2000)


it('times out a stalled identity provider, aborting its signal without joining', async () => {
  let signal: AbortSignal | undefined
  const transport = createHandoffTransport(s => { signal = s; return new Promise(() => {}) }, { identityTimeoutMs: 10 })
  const prior = native.join_room_async.mock.calls.length
  await expect(transport.join(createHandoffLink().room, vi.fn(), vi.fn())).rejects.toThrow(/identity timed out/)
  expect(signal?.aborted).toBe(true)
  expect(native.join_room_async).toHaveBeenCalledTimes(prior)
  transport.leave()
})

it('cancels identity resolution on leave, even if the provider never resolves', async () => {
  let signal: AbortSignal | undefined
  const transport = createHandoffTransport(s => { signal = s; return new Promise(() => {}) })
  const prior = native.join_room_async.mock.calls.length
  const joined = transport.join(createHandoffLink().room, vi.fn(), vi.fn())
  transport.leave()
  await expect(joined).rejects.toThrow(/closed/)
  expect(signal?.aborted).toBe(true)
  expect(native.join_room_async).toHaveBeenCalledTimes(prior)
})

it('rejects a legacy or malformed identity rather than initializing mist', async () => {
  const transport = createHandoffTransport(async () => 'node-legacy')
  const prior = native.join_room_async.mock.calls.length
  await expect(transport.join(createHandoffLink().room, vi.fn(), vi.fn())).rejects.toThrow(/identity unavailable/)
  expect(native.join_room_async).toHaveBeenCalledTimes(prior)
  transport.leave()
})
