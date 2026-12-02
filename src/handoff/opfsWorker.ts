// Safari and older OPFS implementations expose sync access handles only in workers.
interface SyncHandle {
  write(bytes: Uint8Array<ArrayBuffer>, options: { at: number }): number
  truncate(size: number): void
  flush(): void
  close(): void
}
type Request = { handle: FileSystemFileHandle } | { bytes: Uint8Array<ArrayBuffer> } | { close: true }
const worker = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(data: unknown): void }
let handle: SyncHandle | undefined
let offset = 0
worker.onmessage = async ({ data }) => {
  try {
    if ('handle' in data) {
      handle = await (data.handle as FileSystemFileHandle & { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle()
      handle.truncate(0)
    } else if ('bytes' in data) {
      if (!handle || handle.write(data.bytes, { at: offset }) !== data.bytes.length) throw new Error('Incomplete disk write')
      offset += data.bytes.length
    } else {
      handle?.flush(); handle?.close(); handle = undefined
    }
    worker.postMessage({ ok: true })
  } catch (error) {
    try { handle?.close() } catch { /* best effort */ }
    handle = undefined
    worker.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
}
export {}

