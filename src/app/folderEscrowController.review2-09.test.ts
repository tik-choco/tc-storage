import { afterEach, expect, it } from 'vitest'
import { GcServer, controller, resetHarness } from '../escrow/contentPackGcHarness.js'

afterEach(resetHarness)

it('shows zero protected files when the latest save omits the only file and its old pack is gone', async () => {
  const server = new GcServer(), app = await controller(server)
  const first = await app.edit('lost source')
  const pack = first.packs[0]
  server.slots.delete(pack.head.slot)
  server.blobs.delete(pack.head.cid)
  app.data.clear()

  const current = await app.rename()
  expect(current.contents).toEqual([])
  expect(current.omitted?.[0].reason).toBe('unavailable')
  expect(app.c.view).toMatchObject({ status: 'saved-with-omissions', totalFiles: 1, omittedFiles: 1 })
  expect(app.c.view.protectedFiles).toBe(0)
})
