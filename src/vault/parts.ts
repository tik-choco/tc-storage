import type { VaultParts } from '@tik-choco/mistvault'
import { MAX_STORED_FILE_BYTES } from '../storage/fileIO.js'
import { sha256Hex } from '../crypto/crypto.js'
import { isInTrash } from '../storage/trash.js'
import { withVaultHost, type VaultHost } from './host.js'
import type { VaultState } from './state.js'
import { vaultText } from './i18n.js'

function checksum(id: string) {
  if (!/^f:[a-f0-9]{64}$/.test(id)) throw new Error(vaultText().invalidPart)
  return id.slice(2)
}
const references = (host: VaultHost, hash: string) => host.getSnapshot().files.filter(f => !f.deletedAt && f.checksum === hash)
// The vault keeps a deleted file's contents for as long as it can be restored from the trash.
const kept = (host: VaultHost, hash: string) => host.getSnapshot().files.filter(f => f.checksum === hash && (!f.deletedAt || isInTrash(f)))

export const parts: VaultParts<VaultState> = {
  immutable: true, // IDs are content hashes.
  list(state) {
    // readBrowserFile and the edit/inbox paths stamp the SHA-256 and raw byte count.
    const sizes = new Map<string, number>()
    for (const f of state.files) if (!f.deletedAt) sizes.set('f:' + f.checksum, f.size)
    for (const f of state.files) if (isInTrash(f) && !sizes.has('f:' + f.checksum)) sizes.set('f:' + f.checksum, f.size)
    return [...sizes.keys()].sort().map(id => ({ id, size: sizes.get(id)! }))
  },
  async read(id) {
    const hash = checksum(id)
    return withVaultHost(async host => {
      for (const f of kept(host, hash)) {
        let bytes: Uint8Array
        try { bytes = await host.readFileBytes(f) } catch { continue }
        if (bytes.length !== f.size || await sha256Hex(bytes) !== hash) throw new Error(vaultText().invalidPart)
        return bytes
      }
      return null // Missing content is an omission, not a failed main checkpoint.
    })
  },
  async has(id) {
    const hash = checksum(id)
    return withVaultHost(async host => {
      const files = references(host, hash)
      // Every alias must be openable, including copies encrypted under different keys.
      for (const f of files) if (!await host.hasFileBytes(f)) return false
      return files.length > 0
    })
  },
  async write(id, bytes) {
    const hash = checksum(id)
    if (bytes.length > MAX_STORED_FILE_BYTES || await sha256Hex(bytes) !== hash) throw new Error(vaultText().invalidPart)
    await withVaultHost(async host => {
      const files = references(host, hash)
      if (files.some(f => f.size !== bytes.length)) throw new Error(vaultText().invalidPart)
      let failure: unknown
      for (const f of files) {
        try { await host.installFileBytes(f, bytes) } catch (error) { failure = error }
      }
      if (failure) throw failure
    })
  },
}
