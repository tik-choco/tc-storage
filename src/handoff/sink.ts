import { saveBlob, type DeviceSaveBatch, type DeviceSaveRequest } from '../storage/fileIO.js'
import type { FileInfo } from './protocol.js'
import type { HandoffSink } from './session.js'

export const MEMORY_LIMIT = 200 * 1024 ** 2
function diskError(error: unknown): Error {
  if (error instanceof Error && error.name === 'AbortError') return error
  return new Error('Disk write failure: ' + (error instanceof Error ? error.message : String(error)), { cause: error })
}
const TEMP_PREFIX = 'tc-handoff-temp-'
const STALE_AGE = 24 * 60 * 60_000
type PickerWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
  showDirectoryPicker?: (options: { mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>
}
type Writer = { write(bytes: Uint8Array<ArrayBuffer>): Promise<void>; flush(): Promise<void>; close(): Promise<void>; abort(): Promise<void> }
export type SaveStrategy = 'picker' | 'opfs' | 'memory'
type OnDeviceSaveReady = (batch: DeviceSaveBatch) => void

function publishDeviceSaves(requests: DeviceSaveRequest[], onDeviceSaveReady?: OnDeviceSaveReady, release?: () => Promise<void>): void {
  if (!requests.length) return
  if (!onDeviceSaveReady) throw new Error('Device save UI unavailable')
  onDeviceSaveReady({ requests, release })
}

export function availableSaveStrategy(files: readonly FileInfo[]): SaveStrategy {
  const w = window as PickerWindow
  if (files.length === 1 ? w.showSaveFilePicker : w.showDirectoryPicker) return 'picker'
  return typeof navigator.storage?.getDirectory === 'function' ? 'opfs' : 'memory'
}

// Keep disk operations serialized even when cancellation happens during a write/open.
function serialize(sink: HandoffSink): HandoffSink {
  let tail: Promise<unknown> = Promise.resolve()
  let cancelled = false
  const controller = new AbortController()
  const run = (fn: () => Promise<void>) => {
    const result = tail.then(() => {
      if (cancelled) throw new Error('Transfer cancelled')
      return fn().catch(error => { throw diskError(error) })
    })
    tail = result.catch(() => {})
    return result
  }
  return {
    begin: file => run(() => sink.begin(file)),
    write: (file, bytes) => run(() => sink.write(file, bytes)),
    end: file => run(() => sink.end(file)),
    finish: () => run(() => sink.finish(controller.signal)),
    abort: async () => { cancelled = true; controller.abort(); await tail; await sink.abort() },
  }
}

// One disk request per 15 KiB frame makes the browser process grow with the file size.
// At most this much received data per open file waits in memory.
const WRITE_BYTES = 1024 ** 2
function batched(writer: Omit<Writer, 'flush'>): Writer {
  let buffer: Uint8Array<ArrayBuffer> | undefined, used = 0
  const flush = async () => {
    if (!buffer || !used) return
    const bytes = used === buffer.length ? buffer : buffer.slice(0, used)
    buffer = undefined; used = 0
    await writer.write(bytes)
  }
  return {
    async write(bytes) {
      if (used + bytes.length > WRITE_BYTES) await flush()
      buffer ??= new Uint8Array(WRITE_BYTES)
      buffer.set(bytes, used); used += bytes.length
    },
    flush,
    async close() { await flush(); await writer.close() },
    async abort() { buffer = undefined; used = 0; await writer.abort() },
  }
}

async function streamWriter(handle: FileSystemFileHandle, opfs: boolean): Promise<Writer> {
  if (typeof handle.createWritable === 'function') {
    try {
      const writer = await handle.createWritable({ keepExistingData: false })
      return batched({ write: bytes => writer.write(bytes), close: () => writer.close(), abort: () => writer.abort() })
    } catch (error) {
      if (!opfs || !(error instanceof DOMException && error.name === 'NotSupportedError')) throw error
    }
  }
  if (!opfs) throw new Error('This browser cannot write to the selected file')
  const worker = new Worker(new URL('./opfsWorker.ts', import.meta.url), { type: 'module' })
  let closed = false
  // Closing flushes the whole file, which takes far longer than a write for large files.
  const request = (data: unknown, timeoutMs = 25_000): Promise<void> => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { closed = true; worker.terminate(); reject(new Error('OPFS write timed out')) }, timeoutMs)
    worker.onmessage = ({ data }) => { clearTimeout(timer); data.ok ? resolve() : reject(new Error(data.error)) }
    worker.onerror = () => { clearTimeout(timer); closed = true; worker.terminate(); reject(new Error('OPFS worker failed')) }
    try { worker.postMessage(data) } catch (error) { clearTimeout(timer); reject(error) }
  })
  try { await request({ handle }) } catch (error) { worker.terminate(); throw error }
  return batched({
    write: bytes => request({ bytes }),
    close: async () => { try { await request({ close: true }, 10 * 60_000) } finally { closed = true; worker.terminate() } },
    abort: async () => { if (!closed) { closed = true; try { await request({ close: true }) } finally { worker.terminate() } } },
  })
}

function safeName(name: string): string {
  const safe = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '')
  return !safe || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(safe) ? '_' + safe : safe
}
async function uniqueHandle(dir: FileSystemDirectoryHandle, original: string) {
  const name = safeName(original)
  for (let n = 0; n < 10_000; n++) {
    const candidate = n ? n + '-' + name : name
    try { await dir.getFileHandle(candidate) }
    catch (error) {
      if (error instanceof DOMException && error.name === 'TypeMismatchError') continue
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      return { name: candidate, handle: await dir.getFileHandle(candidate, { create: true }) }
    }
  }
  throw new Error('No available file name')
}

async function pickerSink(files: FileInfo[]): Promise<HandoffSink> {
  const w = window as PickerWindow
  const single = files.length === 1 ? await w.showSaveFilePicker!({ suggestedName: safeName(files[0].name) }) : undefined
  const dir = single ? undefined : await w.showDirectoryPicker!({ mode: 'readwrite' })
  const writers = new Map<number, Writer>()
  const created = new Set<string>()
  return {
    async begin(file) {
      let handle = single
      if (!handle) {
        const entry = await uniqueHandle(dir!, files[file].name)
        created.add(entry.name); handle = entry.handle
      }
      writers.set(file, await streamWriter(handle, false))
    },
    async write(file, bytes) { await writers.get(file)!.write(bytes) },
    // Keep uncommitted FSA streams until every file is verified.
    async end(file) { await writers.get(file)!.flush() },
    async finish(signal) {
      for (const [file, writer] of writers) { signal?.throwIfAborted(); await writer.close(); writers.delete(file) }
      signal?.throwIfAborted()
      created.clear()
    },
    async abort() {
      await Promise.allSettled([...writers.values()].map(w => w.abort()))
      writers.clear()
      if (dir) for (const name of created) await dir.removeEntry(name).catch(() => {})
      created.clear()
    },
  }
}

async function opfsSink(files: FileInfo[], signal?: AbortSignal, onDeviceSaveReady?: OnDeviceSaveReady): Promise<HandoffSink> {
  const root = await navigator.storage.getDirectory()
  signal?.throwIfAborted()
  // Fail before the transfer rather than hours into it. Estimates can be missing or zero.
  const { quota, usage } = await navigator.storage.estimate?.().catch(() => undefined) ?? {}
  signal?.throwIfAborted()
  if (quota && files.reduce((sum, file) => sum + file.size, 0) > quota - (usage ?? 0)) throw new Error('Browser storage quota is too small for these files')
  const name = TEMP_PREFIX + Date.now() + '-' + crypto.randomUUID()
  // A lock lives only as long as this page does. Other tabs may sweep crash
  // remnants immediately without removing files of a live transfer.
  const unlock = await holdTempLock(name)
  let dir: FileSystemDirectoryHandle
  try { signal?.throwIfAborted(); dir = await root.getDirectoryHandle(name, { create: true }) }
  catch (error) { unlock(); throw error }
  const handles: FileSystemFileHandle[] = []
  let writer: Writer | undefined
  let removing: Promise<void> | undefined
  const remove = () => removing ??= (async () => {
    try {
      for (let attempt = 0; ; attempt++) {
        try { await root.removeEntry(name, { recursive: true }); break }
        catch (error) {
          if (error instanceof DOMException && error.name === 'NotFoundError') break
          if (attempt >= 1) throw error
          await new Promise(resolve => setTimeout(resolve, 50))
        }
      }
      handles.length = 0
    } finally { unlock() }
  })().catch(error => {
    removing = undefined // A later abort may retry a failed removal.
    throw error
  })
  return {
    async begin(file) {
      const handle = await dir.getFileHandle(String(file), { create: true })
      handles[file] = handle
      writer = await streamWriter(handle, true)
    },
    async write(_file, bytes) { await writer!.write(bytes) },
    async end() { await writer!.close(); writer = undefined },
    async finish(signal) {
      const requests: DeviceSaveRequest[] = []
      let retained = false
      try {
        // File is a disk-backed Blob; never call arrayBuffer() on it.
        for (const [i, handle] of handles.entries()) {
          signal?.throwIfAborted()
          const file = await handle.getFile()
          signal?.throwIfAborted()
          const result = await saveBlob(file, safeName(files[i].name), { mimeType: files[i].mime, deferShare: true })
          if (result.status === 'needs-tap') requests.push(result.request)
        }
        // Let browser navigation consume the object URLs before removal.
        await new Promise(resolve => setTimeout(resolve, 100))
        signal?.throwIfAborted()
        // A prepared File can still refer to the OPFS bytes. Transfer cleanup
        // ownership to the save UI until all queued files are handled.
        if (requests.length) {
          publishDeviceSaves(requests, onDeviceSaveReady, remove)
          retained = true
        }
      } finally { if (!retained) await remove() }
    },
    async abort() { try { await writer?.abort() } finally { writer = undefined; await remove() } },
  }
}

async function holdTempLock(name: string): Promise<() => void> {
  if (!navigator.locks) return () => {}
  let unlock!: () => void
  const held = new Promise<void>(resolve => { unlock = resolve })
  await new Promise<void>((resolve, reject) => {
    void navigator.locks.request(name, async () => { resolve(); await held }).catch(reject)
  })
  return unlock
}

function memorySink(files: FileInfo[], onDeviceSaveReady?: OnDeviceSaveReady): HandoffSink {
  if (files.reduce((sum, file) => sum + file.size, 0) > MEMORY_LIMIT) throw new Error('Disk access unavailable: memory downloads are limited to 200 MiB')
  const chunks: Uint8Array<ArrayBuffer>[][] = []
  return {
    async begin(file) { chunks[file] = [] },
    async write(file, bytes) { chunks[file].push(bytes) },
    async end() {},
    async finish(signal) {
      const requests: DeviceSaveRequest[] = []
      try {
        for (const [i, file] of files.entries()) {
          signal?.throwIfAborted()
          const result = await saveBlob(new Blob(chunks[i], { type: file.mime }), safeName(file.name), { deferShare: true })
          if (result.status === 'needs-tap') requests.push(result.request)
        }
        signal?.throwIfAborted()
        publishDeviceSaves(requests, onDeviceSaveReady)
      } finally { chunks.length = 0 }
    },
    async abort() { chunks.length = 0 },
  }
}

export async function makeHandoffSink(files: FileInfo[], strategy = availableSaveStrategy(files), signal?: AbortSignal, onDeviceSaveReady?: OnDeviceSaveReady): Promise<HandoffSink> {
  signal?.throwIfAborted()
  try {
    if (strategy === 'picker') return serialize(await pickerSink(files))
    if (strategy === 'opfs') return serialize(await opfsSink(files, signal, onDeviceSaveReady))
  } catch (error) { throw diskError(error) }
  return serialize(memorySink(files, onDeviceSaveReady))
}

/** Never sweep ordinary mist storage or a recent transfer in another tab. */
export async function sweepHandoffTemps(now = Date.now()): Promise<void> {
  try {
    if (typeof navigator.storage?.getDirectory !== 'function') return
    const root = await navigator.storage.getDirectory()
    for await (const [name, entry] of root.entries()) {
      const match = /^tc-handoff-temp-(\d+)-[0-9a-f-]{36}$/.exec(name)
      if (entry.kind === 'directory' && match) {
        const remove = () => root.removeEntry(name, { recursive: true }).catch(() => {})
        if (navigator.locks) await navigator.locks.request(name, { ifAvailable: true }, async lock => { if (lock) await remove() })
        else if (now - Number(match[1]) > STALE_AGE) await remove()
      }
    }
  } catch { /* Not all browsers expose OPFS; nothing to sweep. */ }
}
