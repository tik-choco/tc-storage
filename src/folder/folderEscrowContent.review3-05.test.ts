import { afterEach, expect, it, vi } from 'vitest'
import { deriveEscrowKeys, parseEscrowMessage } from '@tik-choco/mistvault'
import { controller, empty, GcServer, resetHarness } from '../escrow/contentPackGcHarness.js'
import { APP, folderInput, manifestSlots } from './folderCheckpoint.js'
import { PACK_GC_GRACE_MS, PACK_GC_MIN_GENERATIONS } from './folderEscrowContent.js'
import { stampFilePatch } from '../storage/crdt.js'

afterEach(() => { resetHarness(); vi.restoreAllMocks() })

it('tracks a replica that served the pack during its transition from live to retained', async () => {
  class TracedServer extends GcServer {
    replicaGets: string[] = []
    override transport(provider?: string) {
      const t = super.transport(provider)
      const send = t.send
      t.send = (room, to, bytes) => {
        const m = parseEscrowMessage(bytes)
        if (provider === 'provider-b' && m?.type === 'escrow_get') this.replicaGets.push(m.slot)
        send(room, to, bytes)
      }
      return t
    }
  }
  const server = new TracedServer()
  const a = await controller(server)
  const pack = (await a.edit('keep both replicas accountable')).packs[0]
  const slot = pack.head.slot
  const main = (await deriveEscrowKeys(APP, folderInput('root', 'secret'))).slot
  a.c.dispose()

  // B receives both heads. It becomes the writer for exactly the retirement transition.
  const replica = new Map(server.slots)
  server.heads.set('provider-b', replica)
  server.depart('provider-a')
  server.arrive('provider-b')
  const b = await controller(server, a.snapshot)
  const retained = await b.mutate((s, stamp, node) => {
    const at = stamp()
    s.files = s.files.map(f => stampFilePatch(f, { deletedAt: at }, at, node))
  })
  expect(server.replicaGets).toContain(slot)
  expect(retained.retained?.find(p => p.head.slot === slot)?.holders).toEqual(['provider-a', 'provider-b'])
  expect(replica.has(slot)).toBe(true)
  const retired = await b.rename()
  expect(retired.retired?.find(p => p.head.slot === slot)?.holders).toEqual(['provider-a', 'provider-b'])
  b.c.dispose()

  server.slots.set(main, replica.get(main)!)
  server.depart('provider-b')
  server.arrive('provider-a')
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + PACK_GC_GRACE_MS + 1000)
  const last = await controller(server, b.snapshot)
  let latest = retired
  for (let i = 0; i < PACK_GC_MIN_GENERATIONS + 4; i++) latest = await last.rename()
  expect(server.slots.has(slot)).toBe(false)
  expect(replica.has(slot)).toBe(true)
  expect(manifestSlots(latest).has(slot), 'the offline B still occupies this slot and owes a delete acknowledgement').toBe(true)
  expect(latest.deleting?.find(p => p.head.slot === slot)?.holders).toEqual(['provider-b'])
  server.arrive('provider-b')
  expect(manifestSlots(await last.rename()).has(slot)).toBe(false)
  expect(replica.has(slot)).toBe(false)
}, 30000)

it('carries a holder observed through a cached live descriptor into the newly retired descriptor', async () => {
  const server = new GcServer()
  const a = await controller(server)
  const pack = (await a.edit('cached pack')).packs[0]
  const cached = structuredClone(a.stored)
  const retained = await a.mutate((s, stamp, node) => {
    const at = stamp()
    s.files = s.files.map(f => stampFilePatch(f, { deletedAt: at }, at, node))
  })
  expect(retained.retained?.[0].holders).toEqual(['provider-a'])
  a.c.dispose()

  server.heads.set('provider-b', new Map(server.slots))
  server.depart('provider-a')
  server.arrive('provider-b')
  const b = await controller(server, a.snapshot, cached)
  const next = await b.rename()
  expect(next.retired?.find(p => p.head.slot === pack.head.slot)?.holders).toEqual(['provider-a', 'provider-b'])
})

it('records the provider that serves a recovered upload whose legacy intent has no holder', async () => {
  const server = new GcServer()
  const first = await controller(server)
  server.rejectCheckpointPut = true
  await first.edit('unpublished pack', { allowError: true })
  first.c.dispose()
  const local = structuredClone(first.stored)
  const [intent] = local.pendingUploads!
  delete intent.provider

  server.rejectCheckpointPut = false
  const next = await controller(server, empty(), local)
  const checkpoint = await next.rename()
  expect(checkpoint.retired?.find(p => p.nonce === intent.nonce)?.holders).toEqual(['provider-a'])
})
