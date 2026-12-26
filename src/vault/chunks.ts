import type { VaultParts } from '@tik-choco/mistvault'
import { MAX_STORED_FILE_BYTES } from '../storage/fileIO.js'
import { vaultText } from './i18n.js'
import type { VaultState } from './state.js'

// Wire constants. Keep every slot the original adapter could write. Larger files never
// put a manifest or a prefix in f:<hash>, which old clients interpret as complete bytes.
// The v1 checkpoint already preserves both inputs, even across saves by older clients.
const singleLimit = 32 * 1024 ** 2 - 64 * 1024
const chunkBytes = 24 * 1024 ** 2
type Part = { id: string; size: number }

export function fileParts(id: string, size: number): Part[] {
  if (size <= singleLimit || size > MAX_STORED_FILE_BYTES) return [{ id, size }]
  return Array.from({ length: Math.ceil(size / chunkBytes) }, (_, index) => ({
    id: `c1:${id.slice(2)}:${index}`,
    size: Math.min(chunkBytes, size - index * chunkBytes),
  }))
}

export function wholeFileId(id: string) {
  return id.startsWith('c1:') ? 'f:' + id.split(':')[1] : id
}

type FilePass = {
  file: Part
  chunks: Part[]
  present?: Promise<boolean>
  discarded?: boolean
  incoming?: { bytes: Uint8Array; received: Set<number> }
}

// Keep claims, local validation and installation at file granularity. Mistvault owns
// each chunk's encrypted slot, generation checks, repair and delayed collection.
export function chunkedParts(files: VaultParts<VaultState>): VaultParts<VaultState> & { beginPass(): void } {
  const groups = new Map<string, FilePass>()
  let reading: { group: FilePass; bytes: Promise<Uint8Array | null> } | undefined
  const incoming = new Set<FilePass>()

  function locate(id: string) {
    const group = groups.get(wholeFileId(id))
    const index = group?.chunks.findIndex(part => part.id === id)
    if (!group || index === undefined || index < 0) throw new Error(vaultText().invalidPart)
    return { group, index, chunk: group.chunks[index] }
  }

  return {
    immutable: files.immutable,
    maxBytes: singleLimit,
    // The session takes a snapshot for each pass. GC can independently list an
    // older checkpoint during a restore, so list() must not reset active transfers.
    beginPass() {
      groups.clear()
      incoming.clear()
      reading = undefined
    },
    list(state) {
      return files.list(state).flatMap(file => {
        const chunks = fileParts(file.id, file.size)
        if (chunks.length > 1 && !groups.has(file.id)) groups.set(file.id, { file, chunks })
        return chunks
      })
    },
    async read(id) {
      if (!id.startsWith('c1:')) return files.read(id)
      const { group, index, chunk } = locate(id)
      // Adjacent reads share one verified local decode, including concurrent reads.
      if (reading?.group !== group) reading = { group, bytes: files.read(group.file.id) }
      const current = reading
      try {
        const bytes = await current.bytes
        if (!bytes) return null
        if (bytes.length !== group.file.size) throw new Error(vaultText().invalidPart)
        return bytes.slice(index * chunkBytes, index * chunkBytes + chunk.size)
      } finally {
        if (reading === current && index === group.chunks.length - 1) reading = undefined
      }
    },
    async has(id) {
      if (!id.startsWith('c1:')) return files.has(id)
      const { group } = locate(id)
      return group.present ??= files.has(group.file.id)
    },
    async write(id, bytes) {
      if (!id.startsWith('c1:')) return files.write(id, bytes)
      const { group, index, chunk } = locate(id)
      if (group.discarded || bytes.length !== chunk.size) throw new Error(vaultText().invalidPart)
      // Two transfers can overlap. Bound memory even if many files lack a chunk.
      if (!group.incoming && incoming.size >= 2) {
        const oldest = incoming.values().next().value!
        oldest.discarded = true // A late chunk must report pending and retry next pass.
        oldest.incoming = undefined
        incoming.delete(oldest)
      }
      incoming.add(group)
      const buffer = group.incoming ??= { bytes: new Uint8Array(group.file.size), received: new Set<number>() }
      buffer.bytes.set(bytes, index * chunkBytes)
      buffer.received.add(index)
      if (buffer.received.size !== group.chunks.length) return
      incoming.delete(group)
      group.incoming = undefined
      await files.write(group.file.id, buffer.bytes)
    },
  }
}
