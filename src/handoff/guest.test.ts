import { afterEach, expect, it, vi } from 'vitest'
import { createHandoffLink, encodeHandoffLink, GUEST_HISTORY_KEY, isGuestHandoffEntry, leaveGuestHandoffEntry } from './handoffLink.js'
import type { HandoffTransport } from './session.js'

const normalStartup = vi.hoisted(() => vi.fn())
const render = vi.hoisted(() => vi.fn())
vi.mock('../normalStartup.js', () => { normalStartup(); return { startNormalApp: normalStartup } })
vi.mock('preact', async importOriginal => ({ ...await importOriginal<typeof import('preact')>(), render }))
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.resetModules() })

// Vitest's default environment in this project is Node. Supply Storage-shaped
// objects (including a prototype) and spy on their API rather than adding a DOM dependency.
class FakeStorage {
  data = new Map<string, string>()
  getItem(key: string) { return this.data.get(key) ?? null }
  setItem(key: string, value: string) { this.data.set(key, value) }
  removeItem(key: string) { this.data.delete(key) }
  clear() { this.data.clear() }
}

it('boots only the guest path, generates an ephemeral DID, and leaves existing storage untouched', async () => {
  const local = new FakeStorage(), sessionStorage = new FakeStorage()
  local.setItem('tc-storage-settings-v1', 'existing settings')
  local.setItem('tc-storage-did-identity-v1', 'existing identity')
  sessionStorage.setItem('existing', 'session')
  const writes = ['setItem', 'removeItem', 'clear', 'getItem'].map(method =>
    vi.spyOn(FakeStorage.prototype, method as 'setItem' | 'removeItem' | 'clear' | 'getItem'))
  const indexedDB = { open: vi.fn(), deleteDatabase: vi.fn() }
  const serviceWorker = { register: vi.fn(), getRegistrations: vi.fn() }
  const cookie = vi.fn()
  const link = createHandoffLink(), url = new URL(encodeHandoffLink(link, 'https://test.example/'))
  const originalHash = url.hash
  const history = { state: null as Record<string, unknown> | null, replaceState: vi.fn((state, _title, href) => { history.state = state; url.href = new URL(href, url).href }) }
  vi.stubGlobal('Storage', FakeStorage)
  vi.stubGlobal('localStorage', local)
  vi.stubGlobal('sessionStorage', sessionStorage)
  vi.stubGlobal('indexedDB', indexedDB)
  vi.stubGlobal('navigator', { language: 'ja', serviceWorker })
  vi.stubGlobal('location', url)
  vi.stubGlobal('history', history)
  vi.stubGlobal('document', { getElementById: vi.fn(() => ({})), set cookie(value: string) { cookie(value) } })

  await import('../main.js')
  expect(render).toHaveBeenCalledOnce()
  const { GuestHandoffApp, guestIdentity } = await import('./GuestHandoffApp.js')
  const { startHandoffReceive } = await import('../app/useQuickHandoff.js')
  const vnode = render.mock.calls[0][0]
  expect(vnode.type).toBe(GuestHandoffApp)
  expect(history.replaceState).toHaveBeenCalledExactlyOnceWith({ [GUEST_HISTORY_KEY]: true }, '', '/')
  expect(url.hash).toBe('')
  expect(isGuestHandoffEntry()).toBe(true)
  expect(normalStartup).not.toHaveBeenCalled()
  const initial = vnode.props.initialLink()
  expect(initial).toBe(originalHash)
  expect(vnode.props.initialLink()).toBeUndefined()

  const { isEd25519DidKey } = await import('../crypto/didIdentity.js')
  const { startSender, sourceFromFile } = await import('./session.js')
  const leave = vi.fn()
  const joined = vi.fn()
  let nodeId = ''
  type Endpoint = { message: Parameters<HandoffTransport['join']>[1]; peer: Parameters<HandoffTransport['join']>[2] }
  const endpoints = new Map<string, Endpoint>()
  const fakeTransport = (id: string, resolveIdentity?: () => Promise<string>): HandoffTransport => ({
    async join(room, message, peer) {
      if (resolveIdentity) { nodeId = await resolveIdentity(); joined(room) }
      endpoints.set(id, { message, peer })
      for (const [other, endpoint] of endpoints) {
        if (other !== id) { endpoint.peer(id, true); peer(other, true) }
      }
    },
    send(to, bytes) { queueMicrotask(() => endpoints.get(to)?.message(id, bytes)) },
    leave() {
      endpoints.delete(id)
      if (id === 'guest') leave()
      for (const endpoint of endpoints.values()) endpoint.peer(id, false)
    },
  })
  const sender = startSender({ link, transport: fakeTransport('sender'), update: vi.fn() },
    [sourceFromFile(new File(['hello'], 'test.txt'))])
  const update = vi.fn()
  const { session } = startHandoffReceive(initial, guestIdentity, update, {
    guest: true,
    transport: (identity, options): HandoffTransport => {
      expect(options.guest).toBe(true)
      return fakeTransport('guest', () => identity(new AbortController().signal))
    },
  })
  const sink = {
    begin: vi.fn(async () => {}),
    write: vi.fn(async () => {}),
    end: vi.fn(async () => {}),
    finish: vi.fn(async () => {}),
    abort: vi.fn(async () => {}),
  }
  try {
    await vi.waitFor(() => expect(update.mock.calls.at(-1)?.[0].phase).toBe('confirm'), { timeout: 5000 })
    expect(joined).toHaveBeenCalledExactlyOnceWith(link.room)
    expect(isEd25519DidKey(nodeId)).toBe(true)
    await session.accept(async () => sink)
    expect((await session.finished).phase).toBe('done')
    expect((await sender.finished).phase).toBe('done')
    expect(sink.finish).toHaveBeenCalledOnce()
    expect(sink.abort).not.toHaveBeenCalled()
  } finally {
    session.cancel(false)
    sender.cancel(false)
    await Promise.all([session.finished, sender.finished])
  }
  expect(leave).toHaveBeenCalledOnce()
  // The marker contains no secret or identity and is removed on explicit app navigation.
  leaveGuestHandoffEntry()
  expect(isGuestHandoffEntry()).toBe(false)
  for (const spy of writes) expect(spy).not.toHaveBeenCalled()
  expect(indexedDB.open).not.toHaveBeenCalled()
  expect(indexedDB.deleteDatabase).not.toHaveBeenCalled()
  expect(cookie).not.toHaveBeenCalled()
  expect(serviceWorker.register).not.toHaveBeenCalled()
  expect(serviceWorker.getRegistrations).not.toHaveBeenCalled()
  expect([...local.data]).toEqual([['tc-storage-settings-v1', 'existing settings'], ['tc-storage-did-identity-v1', 'existing identity']])
  expect([...sessionStorage.data]).toEqual([['existing', 'session']])
}, 20_000)
