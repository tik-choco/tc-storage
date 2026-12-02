import type { FileRecord } from '../storage/domain.js'
import type { HandoffSource } from './session.js'
import { Sha256 } from './sha256.js'
import { CHUNK_BYTES } from './protocol.js'

/** Stored files use base64 data URLs. Decode only the base64 groups overlapping
 * each requested slice, rather than materializing a second whole-file buffer. */
export function sourceFromDataUrl(file: FileRecord, dataUrl: string): HandoffSource {
  const start = dataUrl.indexOf(',') + 1
  if (!start || !/^data:.*;base64,$/i.test(dataUrl.slice(0, start))) throw new Error('Invalid stored file data')
  const padding = dataUrl.endsWith('==') ? 2 : dataUrl.endsWith('=') ? 1 : 0
  if ((dataUrl.length - start) / 4 * 3 - padding !== file.size) throw new Error('Stored file size mismatch')
  return {
    name: file.name, size: file.size, mime: file.mimeType, checksum: file.checksum,
    slice: (from, to) => ({
      async arrayBuffer() {
        const first = Math.floor(from / 3), last = Math.ceil(to / 3)
        const binary = atob(dataUrl.slice(start + first * 4, start + last * 4))
        const bytes = new Uint8Array(to - from)
        for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(from - first * 3 + i)
        return bytes.buffer
      },
    }),
  }
}
export async function verifySource(source: HandoffSource, signal?: AbortSignal): Promise<boolean> {
  const hash = new Sha256()
  for (let offset = 0; offset < source.size; offset += CHUNK_BYTES) {
    signal?.throwIfAborted()
    hash.update(new Uint8Array(await source.slice(offset, Math.min(source.size, offset + CHUNK_BYTES)).arrayBuffer()))
    // Yield periodically for UI cancellation / painting.
    if (offset % (CHUNK_BYTES * 64) === 0) await new Promise(resolve => setTimeout(resolve, 0))
  }
  return hash.digestHex() === source.checksum
}

