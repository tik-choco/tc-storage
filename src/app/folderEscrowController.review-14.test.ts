import { afterEach, expect, it, vi } from 'vitest'
import { parseEscrowMessage } from '@tik-choco/mistvault'
import { controller, empty, resetHarness } from '../escrow/contentPackGcHarness.js'
import { EscrowTestServer } from '../escrow/storageTestTransport.js'

afterEach(resetHarness)

it('restores from the new preferred provider when its arrival overlaps the old provider', async () => {
  const server = new EscrowTestServer()
  const writer = await controller(server)
  await writer.rename()
  await writer.rename()
  const newest = writer.snapshot.folders[0].name
  writer.c.dispose()

  server.depart('provider-a')
  server.arrive('provider-z')
  const reader = await controller(server, empty(), undefined, undefined, 'reader')
  await reader.c.flush()
  expect(reader.snapshot.folders[0].name).not.toBe(newest)
  expect(writer.stored.lastSeq).toBeGreaterThan(reader.stored.lastSeq)
  // A returns with a newer checkpoint while Z is still present, then Z goes away.
  server.arrive('provider-a')
  server.depart('provider-z')
  await reader.c.flush()
  expect(reader.snapshot.folders[0].name).toBe(newest)
})

it('restores the preferred provider even when discovery changes during an older restore', async () => {
  const server = new EscrowTestServer()
  const writer = await controller(server)
  await writer.rename()
  const newest = writer.snapshot.folders[0].name
  writer.c.dispose()
  server.depart('provider-a')
  server.arrive('provider-z')

  const transport = server.transport.bind(server)
  let resume!: () => void
  let started!: () => void
  const pendingGet = new Promise<void>(resolve => { started = resolve })
  vi.spyOn(server, 'transport').mockImplementation(provider => {
    const tx = transport(provider)
    const send = tx.send
    if (provider === 'provider-z') tx.send = (room, to, bytes) => {
      if (parseEscrowMessage(bytes)?.type === 'escrow_get') {
        resume = () => send(room, to, bytes)
        started()
      } else send(room, to, bytes)
    }
    return tx
  })
  const starting = controller(server, empty(), undefined, undefined, 'reader')
  await pendingGet
  server.arrive('provider-a')
  resume()
  const reader = await starting
  expect(reader.snapshot.folders[0].name).toBe(newest)
})
