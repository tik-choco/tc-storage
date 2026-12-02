import { afterEach, expect, it } from 'vitest'
import { deriveEscrowKeys } from '@tik-choco/mistvault'
import { controller, file, GcServer, manifest, resetHarness, session } from '../escrow/contentPackGcHarness.js'
import { APP, CHECKPOINT_SCHEMA, encodeCheckpoint, folderInput, manifestSlots } from '../folder/folderCheckpoint.js'
import { buildContentPacks } from '../folder/folderEscrowContent.js'

afterEach(resetHarness)

it('can finish an already committed deletion on an online holder while another provider is preferred', async () => {
  const server = new GcServer(), original = await session(server)
  const body = Uint8Array.of(42)
  const { packs: [pack] } = await buildContentPacks(original, 'root', 'secret', [await file(body)], null, async () => body)
  const pending = { digest: pack.digest, head: pack.head, nonce: pack.nonce, since: 1, seq: 1, deleteProvider: 'provider-a' }
  const input = folderInput('root', 'secret')
  const saved = await original.client.saveCheckpoint(APP, input, encodeCheckpoint({ ...manifest(), deleting: [pending] }),
    { seq: 1, parent: null, schema: CHECKPOINT_SCHEMA })
  expect(saved.type).toBe('ack')
  const main = (await deriveEscrowKeys(APP, input)).slot
  const preferred = 'earlier-provider'
  server.heads.set(preferred, new Map([[main, server.slots.get(main)!]]))
  server.arrive(preferred)
  const next = await controller(server)
  for (let i = 0; i < 3; i++) await next.rename()
  expect(server.providers.has('provider-a')).toBe(true)
  expect(server.putLog.at(-1)?.provider).toBe(preferred)
  expect(server.slots.has(pack.head.slot)).toBe(false)
}, 10000)

it('retries every reachable holder while another is offline and drops the pack after the last acknowledgement', async () => {
  const server = new GcServer(), original = await session(server)
  const body = Uint8Array.of(7)
  const { packs: [pack] } = await buildContentPacks(original, 'root', 'secret', [await file(body)], null, async () => body)
  const holders = ['provider-a', 'provider-b', 'provider-c']
  const pending = { digest: pack.digest, head: pack.head, nonce: pack.nonce, since: 1, seq: 1, holders }
  const input = folderInput('root', 'secret')
  await original.client.saveCheckpoint(APP, input, encodeCheckpoint({ ...manifest(), deleting: [pending] }),
    { seq: 1, parent: null, schema: CHECKPOINT_SCHEMA })
  const main = (await deriveEscrowKeys(APP, input)).slot
  const preferred = 'earlier-provider'
  server.heads.set(preferred, new Map([[main, server.slots.get(main)!]]))
  server.arrive(preferred)
  for (const holder of holders.slice(1)) server.heads.set(holder, new Map([[pack.head.slot, pack.head]]))
  server.arrive('provider-c')
  const next = await controller(server)
  const partial = await next.rename()
  expect(partial.deleting?.[0]?.holders).toEqual(['provider-b'])
  expect(holders.map(id => server.heads.get(id)?.has(pack.head.slot))).toEqual([false, true, false])
  next.c.dispose()
  server.depart('provider-a')
  server.depart('provider-c')
  server.arrive('provider-b')
  const restarted = await controller(server)
  expect(manifestSlots(await restarted.rename()).has(pack.head.slot)).toBe(false)
  expect(server.heads.get('provider-b')?.has(pack.head.slot)).toBe(false)
  expect(server.putLog.at(-1)?.provider).toBe(preferred)
})
