import { afterEach, expect, it, vi } from 'vitest'
import { deriveEscrowKeys } from '@tik-choco/mistvault'
import { GcServer, controller, resetHarness } from '../escrow/contentPackGcHarness.js'
import { APP, folderInput, manifestSlots } from '../folder/folderCheckpoint.js'
import { PACK_GC_GRACE_MS, PACK_GC_MIN_GENERATIONS } from '../folder/folderEscrowContent.js'
import { stampFilePatch } from '../storage/crdt.js'

afterEach(() => { resetHarness(); vi.restoreAllMocks() })

it('does not forget the upload holder when another provider first promotes a retired pack to deleting', async () => {
  const server = new GcServer(), writer = await controller(server)
  const live = await writer.edit('retained only on A')
  const pack = live.packs[0]
  await writer.mutate((s, tick, node) => {
    const at = tick()
    s.files = s.files.map(f => stampFilePatch(f, { deletedAt: at }, at, node))
  })
  const retired = await writer.rename()
  expect(retired.retired?.some(p => p.head.slot === pack.head.slot)).toBe(true)
  writer.c.dispose()

  // Independent room providers. B has received the current manifest, but this
  // already-retired pack's head and bytes are still stored only by A.
  const main = (await deriveEscrowKeys(APP, folderInput('root', 'secret'))).slot
  server.heads.set('provider-b', new Map([[main, server.slots.get(main)!]]))
  server.depart('provider-a')
  server.arrive('provider-b')
  const later = Date.now() + PACK_GC_GRACE_MS + 1000
  vi.spyOn(Date, 'now').mockReturnValue(later)
  const next = await controller(server, writer.snapshot)
  let latest = retired
  for (let i = 0; i < PACK_GC_MIN_GENERATIONS + 4; i++) latest = await next.rename()
  expect(server.deleteLog).toContain(pack.head.slot)
  expect(server.slots.has(pack.head.slot)).toBe(true)
  expect(server.blobs.has(pack.head.cid)).toBe(true)
  expect(manifestSlots(latest).has(pack.head.slot)).toBe(true)
  expect(latest.deleting?.find(p => p.head.slot === pack.head.slot)?.holders).toEqual(['provider-a'])
  next.c.dispose()
  // A fresh writer can resume from the shared manifest even after the first holder that ACKed leaves.
  server.slots.set(main, server.heads.get('provider-b')!.get(main)!)
  server.depart('provider-b')
  server.arrive('provider-a')
  const last = await controller(server, writer.snapshot)
  expect(manifestSlots(await last.rename()).has(pack.head.slot)).toBe(false)
  expect(server.slots.has(pack.head.slot)).toBe(false)
}, 15000)
