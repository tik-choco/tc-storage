import { expect, it, vi } from 'vitest'
import { handoffError, handoffText } from './i18n.js'

it('provides localized, actionable errors without exposing internal messages', () => {
  const t = handoffText('ja-JP')
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
  try {
    for (const [internal, friendly] of [
      ['Peer disconnected', t.peerError],
      ['Transfer timed out', t.timeoutError],
      ['Handoff link expired', t.expiredHint],
      ['Source checksum mismatch', t.checksumError],
      ['Invalid handoff link', t.invalid],
      ['Camera unavailable', t.cameraError],
      ['Disk write failure: arbitrary browser error', t.diskError],
      ['Transfer exceeds 1 GiB', t.sizeError],
      ['Memory downloads are limited to 200 MiB', t.limited],
      ['Handoff identity timed out', t.identityError],
      ['UNEXPECTED_INTERNAL_DETAIL', t.genericError],
    ]) {
      expect(handoffError(internal, t)).toBe(friendly)
      expect(friendly).not.toContain(internal)
    }
    expect(handoffError('Peer disconnected', handoffText('en-US'))).toBe(handoffText('en-US').peerError)
    expect(debug).toHaveBeenCalledTimes(12)
  } finally { debug.mockRestore() }
})
