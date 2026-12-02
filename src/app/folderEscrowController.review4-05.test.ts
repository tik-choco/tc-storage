import { afterEach, expect, it, vi } from 'vitest'
import { controller, GcServer, resetHarness } from '../escrow/contentPackGcHarness.js'
import { manifestSlots } from '../folder/folderCheckpoint.js'
import { PACK_GC_GRACE_MS, PACK_GC_MIN_GENERATIONS } from '../folder/folderEscrowContent.js'
import { stampFilePatch } from '../storage/crdt.js'

afterEach(() => { resetHarness(); vi.restoreAllMocks() })

it('keeps an observed replica accountable across a rejected manifest PUT and restart', async () => {
  const server = new GcServer()
  const first = await controller(server)
  const original = await first.edit('replicated content')
  const slot = original.packs[0].head.slot
  first.c.dispose()
  const replica = new Map(server.slots)
  server.heads.set('provider-b', replica)
  server.depart('provider-a')
  server.arrive('provider-b')
  const writer = await controller(server, first.snapshot, first.stored)
  const requested = new Set<string>()
  server.beforeGet = id => { requested.add(id) }
  server.rejectCheckpointPut = true
  await writer.mutate((snapshot, stamp, node) => {
    const at = stamp()
    snapshot.files = snapshot.files.map(f => stampFilePatch(f, { deletedAt: at }, at, node))
  }, { allowError: true })
  expect(writer.c.view.reason).toContain('quota')
  expect(writer.stored.lastSeq).toBe(first.stored.lastSeq)
  expect(requested.has(slot)).toBe(true)
  expect(replica.get(slot)?.sig).toBe(original.packs[0].head.sig)
  writer.c.dispose()

  server.depart('provider-b')
  server.arrive('provider-a')
  server.rejectCheckpointPut = false
  const restarted = await controller(server, writer.snapshot, writer.stored)
  await restarted.rename() // live -> retained
  let latest = await restarted.rename() // retained -> retired
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + PACK_GC_GRACE_MS + 1000)
  for (let i = 0; i < PACK_GC_MIN_GENERATIONS + 4; i++) latest = await restarted.rename()
  expect(server.slots.has(slot)).toBe(false)
  expect(replica.has(slot)).toBe(true)
  expect(manifestSlots(latest).has(slot), 'B served the exact head and has never acknowledged DELETE').toBe(true)

  server.arrive('provider-b')
  latest = await restarted.rename()
  expect(replica.has(slot)).toBe(false)
  expect(manifestSlots(latest).has(slot)).toBe(false)
}, 30_000)
