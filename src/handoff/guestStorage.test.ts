import { afterEach, expect, it, vi } from 'vitest'
const mist = vi.hoisted(() => ({
  default: vi.fn(async () => {}),
  disableMistOpfsForGuest: vi.fn(),
  get_config: vi.fn(() => '{}'),
  set_config: vi.fn(() => true),
  init_with_config: vi.fn(() => true),
  storage_add_pinned: vi.fn(),
  storage_get: vi.fn(),
}))
vi.mock('@tik-choco/mistlib', () => mist)
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); vi.resetModules() })

it('applies the guest OPFS gate to the actual npm module in Vitest', async () => {
  const actual = await vi.importActual<typeof import('@tik-choco/mistlib') & { disableMistOpfsForGuest?: () => void }>('@tik-choco/mistlib')
  expect(actual.disableMistOpfsForGuest).toBeTypeOf('function')
})

it('disables the native OPFS bridge before WASM initializes in guest mode', async () => {
  const getItem = vi.fn()
  const setItem = vi.fn()
  vi.stubGlobal('localStorage', { getItem, setItem })
  const { loadMistModule, ensureMistRuntimeInitialized } = await import('../storage/mistStorage.js')
  const runtime = await loadMistModule({ guest: true })
  const nodeId = 'did:key:z6MkiTBz1ymuepQXjJkpvBy32tbz45k7QQ3fcjTnyftb6AMJ'
  ensureMistRuntimeInitialized(runtime, { nodeId }, { guest: true })
  expect(mist.disableMistOpfsForGuest).toHaveBeenCalledOnce()
  expect(mist.disableMistOpfsForGuest.mock.invocationCallOrder[0]).toBeLessThan(mist.default.mock.invocationCallOrder[0])
  expect(mist.init_with_config).toHaveBeenCalledWith(nodeId, expect.stringContaining('"storageSpatialDecayEnabled":false'))
  expect(mist.get_config).not.toHaveBeenCalled()
  expect(mist.set_config).not.toHaveBeenCalled()
  expect(mist.storage_add_pinned).not.toHaveBeenCalled()
  expect(mist.storage_get).not.toHaveBeenCalled()
  expect(getItem).not.toHaveBeenCalled()
  expect(setItem).not.toHaveBeenCalled()
  expect(() => ensureMistRuntimeInitialized(runtime, {}, { guest: true })).toThrow(/identity unavailable/)
})
