import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeHandoffSink, MEMORY_LIMIT, sweepHandoffTemps } from './sink.js'
import type { DeviceSaveBatch, SaveResult } from '../storage/fileIO.js'

const download = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<SaveResult> => ({ status: 'saved' })))
vi.mock('../storage/fileIO.js', () => ({ saveBlob: download }))
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks() })
const info = [{ name: 'first.bin', size: 3, mime: 'application/octet-stream' }, { name: 'second.bin', size: 2, mime: '' }]
const notFound = () => new DOMException('Not found', 'NotFoundError')

function fakeDirectory() {
  const bytes = new Map<string, Uint8Array<ArrayBuffer>[]>()
  const handles = new Map<string, unknown>()
  const writers = new Map<string, { write: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn>; abort: ReturnType<typeof vi.fn> }>()
  const getFileHandle = vi.fn(async (name: string, options?: { create?: boolean }) => {
    if (!handles.has(name)) {
      if (!options?.create) throw notFound()
      const chunks: Uint8Array<ArrayBuffer>[] = []
      bytes.set(name, chunks)
      const writer = {
        write: vi.fn(async (chunk: Uint8Array<ArrayBuffer>) => { chunks.push(chunk) }),
        close: vi.fn(async () => {}),
        abort: vi.fn(async () => { chunks.length = 0 }),
      }
      writers.set(name, writer)
      handles.set(name, {
        createWritable: async () => writer,
        getFile: async () => new File(chunks, name),
      })
    }
    return handles.get(name)
  })
  const removeEntry = vi.fn(async (name: string) => { handles.delete(name); bytes.delete(name) })
  return { dir: { getFileHandle, removeEntry }, handles, bytes, writers }
}
describe('handoff disk sinks', () => {
  it('streams FSA data without overwriting existing files, commits only at DONE', async () => {
    const { dir, handles, writers } = fakeDirectory()
    const existing = { existing: true }
    handles.set('first.bin', existing)
    vi.stubGlobal('window', { showDirectoryPicker: async () => dir })
    const sink = await makeHandoffSink(info, 'picker')
    await sink.begin(0); await sink.write(0, Uint8Array.of(1, 2, 3)); await sink.end(0)
    await sink.begin(1); await sink.write(1, Uint8Array.of(4, 5)); await sink.end(1)
    expect(writers.get('1-first.bin')?.close).not.toHaveBeenCalled()
    expect(writers.get('second.bin')?.close).not.toHaveBeenCalled()
    await sink.finish()
    expect(writers.get('1-first.bin')?.close).toHaveBeenCalledOnce()
    expect(writers.get('second.bin')?.close).toHaveBeenCalledOnce()
    expect(handles.get('first.bin')).toBe(existing)
    expect(download).not.toHaveBeenCalled()
  })
  it('aborts FSA streams and removes newly created directory files on failure', async () => {
    const { dir, handles, writers } = fakeDirectory()
    handles.set('first.bin', { existing: true })
    vi.stubGlobal('window', { showDirectoryPicker: async () => dir })
    const sink = await makeHandoffSink(info, 'picker')
    await sink.begin(0); await sink.write(0, Uint8Array.of(1)); await sink.abort()
    expect(writers.get('1-first.bin')?.abort).toHaveBeenCalledOnce()
    expect(dir.removeEntry).toHaveBeenCalledWith('1-first.bin')
    expect(handles.has('first.bin')).toBe(true)
    expect(handles.has('1-first.bin')).toBe(false)
  })
  it.each([false, true])('deletes OPFS temp directory after success or abort (abort=%s)', async abort => {
    const { dir, writers } = fakeDirectory()
    const root = { getDirectoryHandle: vi.fn(async () => dir), removeEntry: vi.fn(async () => {}) }
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } })
    const sink = await makeHandoffSink(info, 'opfs')
    await sink.begin(0); await sink.write(0, Uint8Array.of(1, 2, 3))
    expect(download).not.toHaveBeenCalled()
    if (abort) {
      await sink.abort()
      expect(writers.get('0')?.abort).toHaveBeenCalledOnce()
      expect(download).not.toHaveBeenCalled()
    } else {
      await sink.end(0)
      await sink.begin(1); await sink.write(1, Uint8Array.of(4, 5)); await sink.end(1)
      expect(download).not.toHaveBeenCalled()
      await sink.finish()
      expect(download).toHaveBeenCalledTimes(2)
      expect(await (download.mock.calls[0][0] as File).arrayBuffer()).toEqual(Uint8Array.of(1, 2, 3).buffer)
    }
    expect(root.removeEntry).toHaveBeenCalledWith(expect.stringMatching(/^tc-handoff-temp-/), { recursive: true })
    expect(root.removeEntry).toHaveBeenCalledOnce()
  })
  it('sweeps only stale handoff directories without touching mist data or live locks', async () => {
    const now = Date.now(), uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
    const stale = 'tc-handoff-temp-' + (now - 25 * 3600_000) + '-' + uuid
    const live = 'tc-handoff-temp-' + now + '-' + uuid
    const root = {
      async *entries() { yield [stale, { kind: 'directory' }]; yield [live, { kind: 'directory' }]; yield ['mist-data', { kind: 'directory' }] },
      removeEntry: vi.fn(async () => {}),
    }
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } })
    await sweepHandoffTemps(now)
    expect(root.removeEntry).toHaveBeenCalledExactlyOnceWith(stale, { recursive: true })
    root.removeEntry.mockClear()
    vi.stubGlobal('navigator', {
      storage: { getDirectory: async () => root },
      locks: { request: async (name: string, _opts: unknown, cb: (lock: unknown) => Promise<void>) => cb(name === live ? null : {}) },
    })
    await sweepHandoffTemps(now)
    expect(root.removeEntry).toHaveBeenCalledExactlyOnceWith(stale, { recursive: true })
  })
  it('enforces the memory-only cap and drops buffers on cancellation', async () => {
    await expect(makeHandoffSink([{ ...info[0], size: MEMORY_LIMIT + 1 }], 'memory')).rejects.toThrow(/200 MiB/)
    const sink = await makeHandoffSink(info, 'memory')
    await sink.begin(0); await sink.write(0, Uint8Array.of(1, 2, 3)); await sink.abort()
    await expect(sink.finish()).rejects.toThrow(/cancelled/)
    expect(download).not.toHaveBeenCalled()
  })
  it.each(['opfs', 'memory'] as const)('publishes all ready-to-save files without waiting for a tap (%s)', async strategy => {
    const { dir } = fakeDirectory()
    const root = { getDirectoryHandle: vi.fn(async () => dir), removeEntry: vi.fn(async () => {}) }
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } })
    const batches: DeviceSaveBatch[] = []
    const share = vi.fn(async (): Promise<SaveResult> => ({ status: 'saved' }))
    download.mockImplementation(async (_blob, name) => ({ status: 'needs-tap', request: { fileName: String(name), save: share } }))
    const sink = await makeHandoffSink(info, strategy, undefined, batch => batches.push(batch))
    try {
      await sink.begin(0)
      await sink.write(0, Uint8Array.of(1, 2, 3))
      await sink.end(0)
      await sink.begin(1)
      await sink.write(1, Uint8Array.of(4, 5))
      await sink.end(1)
      await sink.finish()
      expect(batches).toHaveLength(1)
      expect(batches[0].requests.map(request => request.fileName)).toEqual(['first.bin', 'second.bin'])
      expect(download).toHaveBeenCalledWith(expect.any(Blob), 'first.bin', expect.objectContaining({ deferShare: true }))
      expect(root.removeEntry).not.toHaveBeenCalled()
      expect(share).not.toHaveBeenCalled()
      await batches[0].requests[0].save()
      expect(root.removeEntry).not.toHaveBeenCalled()
      // The UI releases the batch only after every file has been saved or discarded.
      await batches[0].release?.()
      expect(root.removeEntry).toHaveBeenCalledTimes(strategy === 'opfs' ? 1 : 0)
    } finally {
      await sink.abort()
      download.mockImplementation(async () => ({ status: 'saved' }))
    }
    expect(root.removeEntry).toHaveBeenCalledTimes(strategy === 'opfs' ? 1 : 0)
  })
})


it('removes OPFS data even if the browser download fails after verification', async () => {
  const { dir } = fakeDirectory()
  const root = { getDirectoryHandle: vi.fn(async () => dir), removeEntry: vi.fn(async () => {}) }
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } })
  download.mockImplementationOnce(() => { throw new Error('browser download failed') })
  const sink = await makeHandoffSink([info[0]], 'opfs')
  await sink.begin(0); await sink.write(0, Uint8Array.of(1, 2, 3)); await sink.end(0)
  await expect(sink.finish()).rejects.toThrow(/Disk write failure/)
  await sink.abort()
  expect(root.removeEntry).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^tc-handoff-temp-/), { recursive: true })
})

it('allows abort to retry OPFS cleanup after a removal failure', async () => {
  const { dir } = fakeDirectory()
  const removeEntry = vi.fn(async () => {})
    .mockRejectedValueOnce(new Error('busy'))
    .mockRejectedValueOnce(new Error('still busy'))
  const root = { getDirectoryHandle: vi.fn(async () => dir), removeEntry }
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } })
  const sink = await makeHandoffSink([info[0]], 'opfs')
  await sink.begin(0)
  await sink.write(0, Uint8Array.of(1, 2, 3))
  await sink.end(0)
  await expect(sink.finish()).rejects.toThrow(/Disk write failure/)
  await sink.abort()
  expect(removeEntry).toHaveBeenCalledTimes(3)
})

it('does not create an OPFS directory when cancelled during storage capability resolution', async () => {
  const controller = new AbortController()
  let resolve!: (root: unknown) => void
  const root = { getDirectoryHandle: vi.fn(), removeEntry: vi.fn() }
  vi.stubGlobal('navigator', { storage: { getDirectory: () => new Promise(r => { resolve = r }) } })
  const sink = makeHandoffSink(info, 'opfs', controller.signal)
  controller.abort()
  resolve(root)
  await expect(sink).rejects.toMatchObject({ name: 'AbortError' })
  expect(root.getDirectoryHandle).not.toHaveBeenCalled()
  expect(root.removeEntry).not.toHaveBeenCalled()
})

it('writes to disk in bounded batches and keeps the byte order', async () => {
  const { dir, writers } = fakeDirectory()
  vi.stubGlobal('window', { showDirectoryPicker: async () => dir })
  const frame = 15 * 1024, count = 200
  const sink = await makeHandoffSink([{ ...info[0], size: frame * count }, info[1]], 'picker')
  await sink.begin(0)
  for (let i = 0; i < count; i++) await sink.write(0, new Uint8Array(frame).fill(i))
  await sink.end(0)
  const written = writers.get('first.bin')!.write.mock.calls.map(([bytes]) => bytes as Uint8Array<ArrayBuffer>)
  expect(written.length).toBeLessThanOrEqual(4)
  expect(Math.max(...written.map(bytes => bytes.length))).toBeLessThanOrEqual(1024 ** 2)
  const all = new Uint8Array(await new Blob(written).arrayBuffer())
  expect(all.length).toBe(frame * count)
  expect(all.every((value, i) => value === Math.floor(i / frame))).toBe(true)
  await sink.abort()
})

it('rejects an OPFS transfer that exceeds the browser quota before creating files', async () => {
  const root = { getDirectoryHandle: vi.fn(), removeEntry: vi.fn() }
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root, estimate: async () => ({ quota: 10, usage: 7 }) } })
  await expect(makeHandoffSink(info, 'opfs')).rejects.toThrow(/quota/)
  expect(root.getDirectoryHandle).not.toHaveBeenCalled()
})
