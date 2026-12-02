import { afterEach, expect, it, vi } from 'vitest'
import { generateVaultCode } from '@tik-choco/mistvault'
import { captureVaultLink, clearVaultLink, pendingVaultCode } from './link.js'

afterEach(() => { clearVaultLink(); vi.unstubAllGlobals() })
it('scrubs a device link before routing and retains the code until the panel handles it', () => {
  const code = generateVaultCode()
  const location = new URL('https://example.invalid/storage/?folder=old#tc-vault=' + code + '&tab=1')
  vi.stubGlobal('window', { location, history: { state: null, replaceState: (_: unknown, __: string, href: string) => { location.href = href } } })
  captureVaultLink()
  expect(location.search + location.hash).toBe('?folder=old#tab=1')
  expect(pendingVaultCode()).toBe(code)
  captureVaultLink()
  expect(pendingVaultCode()).toBe(code)
  clearVaultLink()
  location.hash = 'tc-vault=broken'
  captureVaultLink()
  expect(location.hash).toBe('')
  expect(pendingVaultCode()).toBeNull()
})
