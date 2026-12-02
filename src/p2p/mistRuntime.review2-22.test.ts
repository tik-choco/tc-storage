import { MistEventId } from './mistEvents.js'
import { expect, it, vi } from 'vitest'
import { encodeEscrowMessage, EscrowClient, parseEscrowMessage } from '@tik-choco/mistvault'
import { createMistEscrowTransport } from '../escrow/mistTransport.js'
import type { MistModule } from '../p2p/p2pTypes.js'
import { registerVaultHost, type VaultHost } from '../vault/host.js'
import { createVaultNode, createVaultTransport } from '../vault/transport.js'

it('reacquires lost native membership when folder escrow and the personal vault retry in the same room', async () => {
  const room = 'personal-room'
  let nativeJoined = false
  let event: (...args: unknown[]) => void = () => {}
  const api = {
    init_with_config: () => true,
    register_event_callback: (cb: typeof event) => { event = cb },
    join_room_async: vi.fn(async () => { nativeJoined = true }),
    leave_room_id: () => { nativeJoined = false },
    is_room_joined: () => nativeJoined,
    get_neighbors_in_room: () => JSON.stringify(nativeJoined ? ['provider'] : []),
    send_message_in_room: (_room: string, _peer: string, bytes: Uint8Array) => {
      if (nativeJoined && parseEscrowMessage(bytes)?.type === 'escrow_hello') {
        event(0, 'provider', encodeEscrowMessage({ v: 1, type: 'escrow_provider', version: 1, maxBlob: 100000 }), room)
      }
    },
  }
  const load = async () => api as unknown as MistModule
  const off = registerVaultHost({ appRooms: () => [] } as unknown as VaultHost)
  const folder = new EscrowClient(createMistEscrowTransport('local', undefined, load), room)
  const personal = new EscrowClient(createVaultTransport({ createNode: () => createVaultNode(load) }), room)
  try {
    await folder.join()
    await personal.join()
    expect(folder.providers.size).toBe(1)
    expect(personal.providers.size).toBe(1)
    expect(api.join_room_async).toHaveBeenCalledTimes(1)
    // The underlying session was lost; the broker still owns both logical leases.
    nativeJoined = false
    event(MistEventId.PeerDisconnected, 'provider', undefined, room)
    expect(folder.providers.size + personal.providers.size).toBe(0)
    await personal.join(true)
    await folder.join(true)
    expect([folder.providers.size, personal.providers.size]).toEqual([1, 1])
    expect(api.join_room_async).toHaveBeenCalledTimes(2)
    nativeJoined = false
    event(MistEventId.PeerDisconnected, 'provider', undefined, room)
    await Promise.all([personal.join(true), folder.join(true)])
    expect(api.join_room_async).toHaveBeenCalledTimes(3)
    expect([folder.providers.size, personal.providers.size]).toEqual([1, 1])
  } finally { personal.dispose(); folder.dispose(); off() }
})
