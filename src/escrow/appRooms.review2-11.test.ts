import { afterEach, expect, it, vi } from 'vitest'
import { createDidIdentity } from '../crypto/didIdentity.js'
import { empty } from './contentPackGcHarness.js'
import { customEscrowRoomError } from './appRooms.js'
import { makeFolderShareUrl, readShareLink } from '../share/shareLinks.js'
import type { FolderRecord } from '../storage/domain.js'

afterEach(() => vi.unstubAllGlobals())

it('reserves the Off link token for disabling backups and permits a case-distinct custom room', async () => {
  vi.stubGlobal('location', new URL('https://example.test/drive'))
  const root = empty().folders[0], owner = await createDidIdentity()
  expect(customEscrowRoomError('off', ['home'])).toBe('invalidRoom')
  expect(customEscrowRoomError('Off', ['home'])).toBeUndefined()
  function link(setting: NonNullable<FolderRecord['escrow']>) {
    const url = makeFolderShareUrl({ ...root, escrow: setting }, 'home', { name: 'Owner' }, owner.did, 'key')
    return readShareLink(new URL(url).hash)!.share.mistl
  }
  expect(() => link({ mode: 'custom', room: 'off' })).toThrow(/off/)
  expect(link({ mode: 'custom', room: 'Off' })).toBe('Off')
  expect(link({ mode: 'off', room: '' })).toBe('off')
})
