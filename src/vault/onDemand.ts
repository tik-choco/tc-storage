import { deriveAutoRoom, derivePartKeys, EscrowClient, loadAppState, loadSettings, PART_SCHEMA, type EscrowTransport, type VaultParts } from '@tik-choco/mistvault'
import { MAX_STORED_FILE_BYTES } from '../storage/fileIO.js'
import { fileParts, wholeFileId } from './chunks.js'
import { sha256Hex } from '../crypto/crypto.js'
import type { FileRecord } from '../storage/domain.js'
import { isStorageFull, RemoteContentError, StorageFullError } from '../util/errors.js'
import { currentVaultHost, withVaultHost } from './host.js'
import { vaultText } from './i18n.js'
import { isKeptOffline } from './offline.js'
import type { VaultState } from './state.js'

export const vaultApp = 'tc-storage'
export const partId = (file: Pick<FileRecord, 'checksum'>) => 'f:' + file.checksum
export const fitsVault = (file: Pick<FileRecord, 'size'>) => Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= MAX_STORED_FILE_BYTES

/** Where the personal vault lives, or undefined while it is off. */
export function vaultDestination(): { code: string; room?: string } | undefined {
  const { mode, code, room } = loadSettings()
  if (mode === 'off' || !code || !loadAppState(vaultApp).enabled) return undefined
  return { code, ...(mode === 'custom' && { room }) }
}

// Bytes opened from the vault are only in memory until the vault session installs them. The session
// has to do that itself: it then records the stored generation. Offering the bytes to it as a local
// copy instead would upload every opened file again.
export type PendingSave = 'unsaved' | 'full'
type Claim = { code: string; phase: 'loading' | PendingSave }
const claims = new Map<string, Claim>()
function claimOf(id: string): Claim | undefined {
  const claim = claims.get(id)
  if (!claim || claim.code === loadSettings().code) return claim
  // Another vault needs a full upload from this device.
  claims.delete(id)
  return undefined
}

const listeners = new Set<() => void>()
export function subscribePendingSaves(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function pendingSaves(): Map<string, PendingSave> {
  const pending = new Map<string, PendingSave>()
  const { code } = loadSettings()
  for (const [id, claim] of claims) {
    if (claim.code === code && claim.phase !== 'loading') pending.set(id, claim.phase)
  }
  return pending
}

function notifyPendingSaves() {
  for (const listener of listeners) listener()
}

// The session lists every part it did not upload as omitted, including contents this device simply
// does not hold. Only files that the vault lacks and this device could have provided matter here.
const unread = new Set<string>()
export function omittedFiles(): string[] {
  const omitted = new Set(loadAppState(vaultApp).omitted.map(wholeFileId))
  if (omitted.size === 0) return []
  const host = currentVaultHost()
  if (!host) return []
  const ids = host.getSnapshot().files
    .filter(file => !file.deletedAt && omitted.has(partId(file)) && (!fitsVault(file) || !unread.has(partId(file)) && host.mayHaveFileBytes(file)))
    .map(partId)
  return [...new Set(ids)].sort()
}

async function keptOffline(id: string): Promise<boolean> {
  return withVaultHost(host => {
    const { files, folders } = host.getSnapshot()
    return files.some(file => !file.deletedAt && partId(file) === id && isKeptOffline(file, folders))
  })
}

/** Leaves file contents in the vault until they are opened or kept offline. */
export function onDemandParts(parts: VaultParts<VaultState>): VaultParts<VaultState> {
  return {
    ...parts,
    // `true` also means "nothing to download". The session still repairs a part the vault lost,
    // and reports it as pending when this device has no copy.
    async has(id) {
      const claim = claimOf(id)
      // The preview cache can satisfy parts.has even after a failed install.
      // Keep requesting installation on subsequent restores until write succeeds.
      if (claim) return claim.phase === 'loading'
      return await parts.has(id) || !await keptOffline(id)
    },
    async read(id) {
      const bytes = claimOf(id) ? null : await parts.read(id)
      if (bytes) unread.delete(id)
      else unread.add(id)
      return bytes
    },
    async write(id, bytes) {
      const claim = claimOf(id)
      try {
        await parts.write(id, bytes)
        if (claims.delete(id)) notifyPendingSaves()
      } catch (error) {
        // For example a full disk. The opened file stays readable for this visit.
        if (claim) {
          claim.phase = isStorageFull(error) ? 'full' : 'unsaved'
          notifyPendingSaves()
        }
        throw error
      }
    },
  }
}

// EscrowClient can leave a room more than once per join; the vault session shares this transport.
function leased(source: EscrowTransport): EscrowTransport {
  let joined = false
  return {
    join: room => { joined = true; return source.join(room) },
    leave: room => { if (joined) { joined = false; source.leave(room) } },
    send: (room, to, bytes) => source.send(room, to, bytes),
    onMessage: (room, cb) => source.onMessage(room, cb),
    onPeer: (room, cb) => source.onPeer(room, cb),
    storageAdd: (name, bytes) => source.storageAdd(name, bytes),
    storageGet: cid => source.storageGet(cid),
  }
}

export async function fetchVaultFile(
  source: EscrowTransport, file: Pick<FileRecord, 'checksum' | 'size'>, timeouts = { provider: 20_000, fetch: 180_000 },
): Promise<Uint8Array> {
  const text = vaultText()
  if (!fitsVault(file)) throw new RemoteContentError(text.tooLarge)
  const destination = vaultDestination()
  if (!destination) throw new RemoteContentError(text.missing)
  const { code } = destination, id = partId(file)
  const room = destination.room ?? await deriveAutoRoom('tc-vault', code)
  const claim: Claim = { code, phase: 'loading' }
  claims.set(id, claim)
  const client = new EscrowClient(leased(source), room, { canPut: () => false })
  try {
    if (!await client.waitForProvider(timeouts.provider)) throw new RemoteContentError(text.unreachable)
    const chunks = fileParts(id, file.size)
    let bytes: Uint8Array | undefined = chunks.length > 1 ? new Uint8Array(file.size) : undefined
    let offset = 0
    for (const chunk of chunks) {
      const latest = await client.fetchLatestWithKeys(derivePartKeys(vaultApp, code, chunk.id), timeouts.fetch)
      if (!latest) throw new RemoteContentError(text.notStored)
      if (latest.head.schema !== PART_SCHEMA || latest.plaintext.length !== chunk.size) throw new RemoteContentError(text.invalidPart)
      if (bytes) bytes.set(latest.plaintext, offset)
      else bytes = latest.plaintext
      offset += chunk.size
    }
    if (!bytes || await sha256Hex(bytes) !== file.checksum) throw new RemoteContentError(text.invalidPart)
    claim.phase = 'unsaved'
    notifyPendingSaves()
    return bytes
  } catch (error) {
    if (claims.get(id) === claim) claims.delete(id)
    if (isStorageFull(error)) throw new StorageFullError(text.storageFull, { cause: error })
    // Joining and transfers fail with library-specific errors. None of them means the file is gone.
    throw error instanceof RemoteContentError ? error : new RemoteContentError(text.unreachable, { cause: error })
  } finally { client.dispose() }
}
