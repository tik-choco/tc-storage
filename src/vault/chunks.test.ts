import { DEFAULT_MAX_PART_BYTES, defaultAppState, loadAppState, saveAppState, SETTINGS_KEY, subscribeSettings } from '@tik-choco/mistvault'
import { afterEach, expect, it, vi } from 'vitest'
import { MAX_STORED_FILE_BYTES } from '../storage/fileIO.js'
import { chunkedParts, fileParts, wholeFileId } from './chunks.js'
import { vaultStorage, watchVaultStorage } from './inventory.js'
import { vaultApp } from './onDemand.js'
import { parts } from './parts.js'
import type { VaultState } from './state.js'

const MiB = 1024 ** 2
const hash = 'a'.repeat(64)
const id = 'f:' + hash

afterEach(() => vi.unstubAllGlobals())

it('preserves all old slots and fixes the v1 chunk layout independently of provider limits', () => {
  expect(fileParts(id, 0)).toEqual([{ id, size: 0 }])
  expect(fileParts(id, DEFAULT_MAX_PART_BYTES)).toEqual([{ id, size: DEFAULT_MAX_PART_BYTES }])
  for (const size of [DEFAULT_MAX_PART_BYTES + 1, 32 * MiB, 32 * MiB + 1, 48 * MiB, MAX_STORED_FILE_BYTES]) {
    const chunks = fileParts(id, size)
    expect(chunks).toHaveLength(Math.ceil(size / (24 * MiB)))
    expect(chunks.reduce((total, part) => total + part.size, 0)).toBe(size)
    chunks.forEach((part, index) => {
      expect(part.id).toBe(`c1:${hash}:${index}`)
      expect(wholeFileId(part.id)).toBe(id)
      expect(part.size).toBeGreaterThan(0)
      expect(part.size).toBeLessThanOrEqual(DEFAULT_MAX_PART_BYTES)
    })
  }
  const size = MAX_STORED_FILE_BYTES + 1
  expect(fileParts(id, size)).toEqual([{ id, size }])
})

it('validates lengths and the whole checksum even for out-of-order and repeated chunks', async () => {
  const state = { files: [{ checksum: hash, size: 32 * MiB }] } as VaultState
  const adapter = chunkedParts(parts)
  const [first, last] = adapter.list(state)
  const tail = new Uint8Array(last.size)
  await expect(adapter.write(last.id, tail.subarray(1))).rejects.toThrow()
  await adapter.write(last.id, tail)
  await adapter.write(last.id, tail)
  adapter.list({ ...state, files: [] }) // Concurrent collection of another checkpoint
  await expect(adapter.write(first.id, new Uint8Array(first.size))).rejects.toThrow()
})

it('hides both live and pending generations from old collectors and preserves old client edits', () => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => disk.set(k, v) })
  const storage = vaultStorage()
  const [a, b] = fileParts(id, 32 * MiB)
  const record = { seq: 1, hash }
  const state = { ...defaultAppState(), parts: { [a.id]: record }, pendingDeletes: { [b.id]: record } }
  saveAppState(vaultApp, state, storage)
  const old = loadAppState(vaultApp)
  expect(old.parts).toEqual({})
  expect(old.pendingDeletes).toEqual({})
  saveAppState(vaultApp, { ...old, dirty: true })
  expect(loadAppState(vaultApp, storage)).toEqual({ ...state, dirty: true })
  saveAppState(vaultApp, defaultAppState(), storage)
  expect(loadAppState(vaultApp, storage)).toEqual(defaultAppState())
})

it('keeps cross-tab notifications working through the inventory view', () => {
  const target = new EventTarget()
  const disk = {} as Storage
  vi.stubGlobal('window', target)
  vi.stubGlobal('StorageEvent', class extends Event {
    constructor(type: string, init: StorageEventInit) { super(type); Object.assign(this, init) }
  })
  const changed = vi.fn()
  const stop = watchVaultStorage(disk)
  const off = subscribeSettings(changed, vaultStorage(disk), target, vaultApp)
  try {
    target.dispatchEvent(new StorageEvent('storage', { key: 'dummy', storageArea: disk }))
    expect(changed).not.toHaveBeenCalled()
    target.dispatchEvent(new StorageEvent('storage', { key: SETTINGS_KEY, storageArea: disk }))
    expect(changed).toHaveBeenCalledOnce()
  } finally { off(); stop() }
})
