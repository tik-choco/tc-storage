import { expect, it, vi } from 'vitest'
import { EscrowClient, utf8 } from '@tik-choco/mistvault'
import { createMistEscrowTransport } from './mistTransport.js'
import type { MistModule } from '../p2p/p2pTypes.js'

it('releases a checkpoint pin that finishes after its folder transaction closes', async () => {
  let start!: () => void
  const started = new Promise<void>(resolve => { start = resolve })
  let finish!: (cid: string) => void
  const added = new Promise<string>(resolve => { finish = resolve })
  const pins = new Set<string>()
  const api = { init_with_config: () => true, register_event_callback: vi.fn(),
    join_room_async: async () => {}, leave_room_id: vi.fn(), get_neighbors_in_room: () => '[]',
    send_message_in_room: vi.fn(), storage_add_pinned: async () => {
      start()
      const cid = await added
      pins.add(cid)
      return cid
    }, storage_unpin: async (cid: string) => { pins.delete(cid) } }
  const tx = createMistEscrowTransport('test-node', 'provider', async () => api as unknown as MistModule)
  const client = new EscrowClient(tx, 'folder-escrow')
  try {
    const save = client.saveCheckpoint('tc-storage', 'test-folder', utf8('checkpoint'),
      { seq: 1, parent: null, schema: 'tc-storage/folder-checkpoint/1' })
    await started
    // Match controller.dispose() and transaction.finally cleanup order.
    client.dispose()
    const disposing = tx.releasePins()
    expect(await save).toMatchObject({ type: 'error', code: 'closed' })
    const finalCleanup = tx.releasePins()
    finish('local-test-cid')
    await Promise.all([disposing, finalCleanup])
    await new Promise(resolve => setTimeout(resolve, 0))
    expect([...pins]).toEqual([])
  } finally {
    finish('local-test-cid')
    client.dispose()
    await tx.releasePins()
  }
})
