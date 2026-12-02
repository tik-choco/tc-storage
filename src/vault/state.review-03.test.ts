import { expect, it } from 'vitest'
import { sha256, utf8 } from '@tik-choco/mistvault'
import { empty, file } from '../escrow/contentPackGcHarness.js'
import { stampFilePatch } from '../storage/crdt.js'
import { applyWorkspace } from './adapter.js'
import { mergeVaultStates, parseVaultState, projectWorkspace } from './state.js'

it('restores a checksum and length belonging to the same edit on a stamp tie', async () => {
  const original = await file(utf8('original'))
  const at = '2026-10-13T00:00:00.000Z'
  // Tabs on the same device share their node ID and millisecond clock.
  const edits = await Promise.all(['a', 'bb'].map(async text => {
    const body = utf8(text)
    return stampFilePatch(original, { size: body.length, checksum: await sha256(body),
      lastCid: undefined, version: 2 }, at, 'same-device')
  }))
  const [a, b] = edits.map(edit => projectWorkspace({ ...empty(), files: [edit] }, {}))
  const result = mergeVaultStates(a, b)
  const merged = result.files[0]
  expect(edits.map(({ checksum, size }) => ({ checksum, size })))
    .toContainEqual({ checksum: merged.checksum, size: merged.size })
  expect(mergeVaultStates(b, a)).toEqual(result)
  expect(mergeVaultStates(result, result)).toEqual(result)
  expect(parseVaultState(JSON.parse(JSON.stringify(result)))).toEqual(result)

  const other = edits.find(edit => edit.checksum !== merged.checksum)!
  const live = { ...empty(), files: [{ ...other, lastCid: 'old-content', lastShareCid: 'old-share' }] }
  const applied = applyWorkspace(live, result).files[0]
  expect(applied.checksum).toBe(merged.checksum)
  expect(applied.dataUrl).toBeUndefined()
  expect(applied.lastCid).toBeUndefined()
  expect(applied.lastShareCid).toBeUndefined()
  const uploaded = stampFilePatch(other, { lastCid: 'other-revision' }, '2026-10-14T00:00:00.000Z', 'uploader')
  const stale = projectWorkspace({ ...empty(), files: [uploaded] }, {})
  expect(mergeVaultStates(stale, result).files[0].lastCid).toBeUndefined()
})
