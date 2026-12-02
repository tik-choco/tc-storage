import { describe, expect, it } from 'vitest'
import { MistEvent } from '@tik-choco/mistlib'
import { MistEventId } from './mistEvents.js'

describe('MistEventId', () => {
  it('matches the installed mistlib MistEvent enum', () => {
    expect(MistEventId.Raw).toBe(MistEvent.Raw)
    expect(MistEventId.PeerConnected).toBe(MistEvent.PeerConnected)
    expect(MistEventId.PeerDisconnected).toBe(MistEvent.PeerDisconnected)
  })
})
