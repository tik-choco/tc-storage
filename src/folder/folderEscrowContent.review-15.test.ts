import { afterEach, expect, it, vi } from 'vitest'
import { buildHead, deriveEscrowKeys, utf8 } from '@tik-choco/mistvault'
import { GcServer, file, manifest, resetHarness, session } from '../escrow/contentPackGcHarness.js'
import { buildContentPacks, sweepDeleting } from './folderEscrowContent.js'
import { encodeCheckpoint, validateCheckpoint } from './folderCheckpoint.js'

afterEach(resetHarness)

it('keeps an inconclusive deletion tracked across a second sweep with a replica offline', async () => {
  const primary = new GcServer()
  const replica = new GcServer()
  const tx = await session(primary)
  const body = utf8('replicated content')
  const { packs: [pack] } = await buildContentPacks(tx, 'root', 'secret', [await file(body)], null, async () => body)
  replica.slots.set(pack.head.slot, pack.head)
  replica.blobs.set(pack.head.cid, primary.blobs.get(pack.head.cid)!.slice())
  const entry = { digest: pack.digest, nonce: pack.nonce, head: pack.head, seq: 1, since: 1 }

  // Exercise the real client's bounded provider history, as in contentPackGc.test.ts.
  const keys = await deriveEscrowKeys('test', 'other-slots')
  for (let i = 0; i < 1024; i++) {
    const slot = i.toString(16).padStart(32, '0')
    const head = await buildHead({ ...keys, slot }, { seq: 1, parent: null, schema: 'test/1',
      comp: 'none', size: 28, cid: 'other', sha256: '0'.repeat(64) })
    primary.slots.set(slot, head)
    await tx.client.getHead(slot)
    primary.slots.delete(slot)
  }
  const remove = vi.spyOn(tx.client, 'deleteSlot')
  const pending = await sweepDeleting(tx, 'root', 'secret', [entry])
  expect(pending).toEqual([entry])
  await expect(remove.mock.results[0].value).resolves.toMatchObject({ type: 'error', code: 'transport' })
  expect(primary.slots.has(pack.head.slot)).toBe(false)
  expect(replica.slots.has(pack.head.slot) && replica.blobs.has(pack.head.cid)).toBe(true)

  expect(await sweepDeleting(tx, 'root', 'secret', pending)).toEqual([entry])
  expect(remove).toHaveBeenCalledTimes(2)
}, 30000)

it('keeps the recorded delete target across a restart on a different provider', async () => {
  const tx = await session(new GcServer())
  const body = utf8('holder')
  const { packs: [pack] } = await buildContentPacks(tx, 'root', 'secret', [await file(body)], null, async () => body)
  const entry = { digest: pack.digest, nonce: pack.nonce, head: pack.head, seq: 1, since: 1, deleteProvider: 'provider-a' }
  const encoded = encodeCheckpoint({ ...manifest(), deleting: [entry] })
  const restored = await validateCheckpoint(encoded, 'root', 'secret', 'app-room')
  const deleteSlot = vi.fn(async () => ({ type: 'deleted' as const }))
  const providers = new Map([['provider-b', { maxBlob: 1024, features: ['delete'] }]])
  const retry = { assertProvider: () => {}, client: { providers, getHead: async () => null, deleteSlot } }
  const pending = await sweepDeleting(retry, 'root', 'secret', restored.deleting!)
  expect(pending).toEqual([entry])
  expect(deleteSlot).not.toHaveBeenCalled()
  providers.clear()
  providers.set('provider-a', { maxBlob: 1024, features: ['delete'] })
  expect(await sweepDeleting(retry, 'root', 'secret', pending)).toEqual([])
  expect(deleteSlot).toHaveBeenCalledOnce()
})
