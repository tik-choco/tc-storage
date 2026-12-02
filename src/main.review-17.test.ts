import { afterEach, expect, it, vi } from 'vitest'
import { generateVaultCode, vaultLink } from '@tik-choco/mistvault'
import { clearVaultLink, pendingVaultCode, useVaultLinkSettings } from './vault/link.js'
import { useShareLinkImport } from './share/shareLinks.js'

const cleanups = vi.hoisted(() => [] as (() => void)[])
const openSettings = vi.hoisted(() => vi.fn())
vi.mock('preact/hooks', async original => ({ ...await original<object>(),
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => void | (() => void)) => {
    const cleanup = effect()
    if (cleanup) cleanups.push(cleanup)
  } }))
// Run the startup entry and the mounted share-link handler with Settings closed.
vi.mock('preact', async original => ({ ...await original<object>(),
  render: () => { useVaultLinkSettings(openSettings); useShareLinkImport(() => {}) } }))
vi.mock('./app.js', () => ({ App: () => null }))
vi.mock('./storage/theme.js', () => ({ applyThemePreference: vi.fn(), loadThemePreference: vi.fn() }))
vi.mock('./pwa.js', () => ({ registerServiceWorker: vi.fn() }))
vi.mock('./storage/appManifest.js', () => ({ writeAppManifest: vi.fn() }))

afterEach(() => {
  cleanups.splice(0).forEach(fn => fn())
  clearVaultLink()
  vi.unstubAllGlobals()
})

it('scrubs a device link followed within the running document and retains it for confirmation', async () => {
  const url = new URL('https://example.invalid/storage/')
  const win = Object.assign(new EventTarget(), { location: url, history: {
    state: null, replaceState: (_state: unknown, _title: string, href: string) => { url.href = href },
  } })
  vi.stubGlobal('window', win)
  vi.stubGlobal('location', url)
  vi.stubGlobal('history', win.history)
  vi.stubGlobal('document', { getElementById: vi.fn() })
  await import('./main.js')
  expect(openSettings).not.toHaveBeenCalled()
  const code = generateVaultCode()
  url.href = vaultLink(url.href, code)
  win.dispatchEvent(new Event('hashchange'))
  expect({ scrubbed: !url.hash.includes('tc-vault='), pending: pendingVaultCode() === code })
    .toEqual({ scrubbed: true, pending: true })
  expect(openSettings).toHaveBeenCalledOnce()
})
