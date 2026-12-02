import { afterEach, expect, it, vi } from 'vitest'
import { folderSyncOwner, mistRuntime } from '../p2p/mistRuntime.js'
import type { MistModule } from '../p2p/p2pTypes.js'
import { notifyVaultRooms, registerVaultHost, type VaultHost } from './host.js'
import { createVaultNode, createVaultTransport } from './transport.js'
import { vault } from './index.js'

const cleanup: (() => void)[] = []
afterEach(() => { for (const fn of cleanup.splice(0)) fn() })
function setup() {
  const rooms = ['home', 'retained']
  cleanup.push(registerVaultHost({ appRooms: () => rooms } as VaultHost))
  let event: (...args: unknown[]) => void = () => {}
  const api = { register_event_callback: (cb: typeof event) => { event = cb },
    join_room_async: vi.fn().mockResolvedValue(undefined), leave_room_id: vi.fn(),
    get_neighbors_in_room: () => '["provider"]', send_message_in_room: vi.fn() }
  const mist = api as unknown as MistModule
  const broker = mistRuntime(mist)
  const transport = createVaultTransport({ createNode: () => createVaultNode(async () => mist),
    storageAdd: vi.fn(), storageGet: vi.fn() })
  return { transport, api, broker, rooms, event: (...args: unknown[]) => event(...args) }
}
it('scopes raw and peer events, shares the runtime and releases just the vault lease', async () => {
  const { transport, broker, api, event } = setup()
  await broker.acquire('home', folderSyncOwner)
  const escrow = Symbol('folder escrow')
  await broker.acquireEscrow('vault', escrow, vi.fn())
  const message = vi.fn(), peer = vi.fn(), bytes = new Uint8Array([1])
  transport.onMessage('vault', message)
  transport.onPeer('vault', peer)
  await transport.join('vault')
  expect(peer).toHaveBeenCalledWith('provider', true)
  event(0, 'peer', bytes, 'home')
  event(0, 'peer', bytes, 'vault')
  expect(message).toHaveBeenCalledTimes(1)
  transport.send('vault', 'peer', bytes)
  expect(api.send_message_in_room).toHaveBeenCalledWith('vault', 'peer', bytes, 0)
  transport.leave('vault')
  expect(broker.owns('home', folderSyncOwner)).toBe(true)
  expect(broker.owns('vault', escrow)).toBe(true)
  expect(api.leave_room_id).not.toHaveBeenCalled()
})
it('blocks retained app rooms and retires the vault before an active or offline room collision', async () => {
  const { transport, api, broker, rooms, event } = setup()
  expect(vault.configure('custom', 'retained')).toBe(false)
  expect(vault.getView().mode).toBe('off')
  await expect(transport.join('retained')).rejects.toThrow()
  expect(api.join_room_async).not.toHaveBeenCalled()
  const peer = vi.fn(), message = vi.fn()
  transport.onPeer('vault', peer)
  transport.onMessage('vault', message)
  await transport.join('vault')
  rooms.push('vault')
  notifyVaultRooms()
  expect(peer).toHaveBeenCalledWith('provider', false)
  expect(() => transport.send('vault', null, new Uint8Array())).toThrow()
  event(0, 'unrelated-peer', new Uint8Array(), 'vault')
  expect(message).not.toHaveBeenCalled()
  await transport.join('other')
  await broker.acquire('other', folderSyncOwner)
  expect(() => transport.send('other', null, new Uint8Array())).toThrow()
  expect(broker.owns('other', folderSyncOwner)).toBe(true)
})
