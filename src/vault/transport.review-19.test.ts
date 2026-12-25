import { expect, it, vi } from 'vitest'
import { EscrowClient } from '@tik-choco/mistvault'
import { mistRuntime } from '../p2p/mistRuntime.js'
import type { MistModule } from '../p2p/p2pTypes.js'
import { registerVaultHost } from './host.js'
import { createVaultNode, createVaultTransport } from './transport.js'

it('releases the logical vault lease on disposal while the native join is still pending', async () => {
  let started!: () => void, finish!: () => void
  const starting = new Promise<void>(resolve => { started = resolve })
  const joining = new Promise<void>(resolve => { finish = resolve })
  const api = { register_event_callback: vi.fn(), get_neighbors_in_room: () => '[]',
    join_room_async: () => { started(); return joining }, leave_room_id: vi.fn(),
    send_message_in_room: vi.fn() } as unknown as MistModule
  const off = registerVaultHost({ appRooms: () => [], getSnapshot: vi.fn(),
    snapshot: vi.fn(), applyWorkspace: vi.fn(), readFileBytes: vi.fn(),
    mayHaveFileBytes: () => false, hasFileBytes: vi.fn(), installFileBytes: vi.fn() })
  const broker = mistRuntime(api)
  const acquire = vi.spyOn(broker, 'acquireEscrow')
  const transport = createVaultTransport({ createNode: () => createVaultNode(async () => api),
    storageGet: vi.fn(), storageAdd: vi.fn() })
  const client = new EscrowClient(transport, 'vault-room')
  const replacement = new EscrowClient(transport, 'vault-room')
  const settled = client.join().catch(() => {})
  try {
    await starting
    const owner = acquire.mock.calls[0][1]
    expect(broker.owns('vault-room', owner)).toBe(true)
    client.dispose()
    await settled
    expect(broker.owns('vault-room', owner)).toBe(false)
    const rejoining = replacement.join()
    await vi.waitFor(() => expect(acquire).toHaveBeenCalledTimes(2))
    const replacementOwner = acquire.mock.calls[1][1]
    finish()
    await rejoining
    expect(broker.owns('vault-room', replacementOwner)).toBe(true)
    expect(api.leave_room_id).not.toHaveBeenCalled()
    replacement.dispose()
    expect(api.leave_room_id).toHaveBeenCalledOnce()
  } finally {
    client.dispose()
    replacement.dispose()
    finish()
    await joining
    await new Promise(resolve => setTimeout(resolve, 0))
    off()
  }
})
