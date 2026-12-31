/**
 * Reconciles tc-storage's local DID identity with the identity record shared
 * by the tc-* apps on this origin.
 *
 * The record holds the private key, so it lives in mistlib's device-local
 * key-value store and never in content-addressed storage. The key names and
 * the pointer format are the same as mistseed's and tc-chat's.
 *
 * tc-storage's nodeId must be available synchronously before mistlib
 * initializes (see localSettings.ts / p2p.ts), and its DID is part of the
 * share links it has issued. The precedence is therefore:
 *
 *  - local mirror present: tc-storage keeps using it. It is published only
 *    when there is no shared record; a different shared record is left alone.
 *  - local mirror absent, shared record present: the shared identity is
 *    adopted and mirrored locally (new app on this device).
 *  - neither present, but the pointer says there was a record: the key is taken
 *    from another app's mirror. If none has it, nothing is minted or written,
 *    because every other app would follow the new DID.
 *  - neither present and no pointer: a fresh identity is minted and then published.
 *
 * Earlier versions stored the record as blocks and kept its CID as the
 * pointer. Such a record is read from this device only, moved to the
 * key-value store, and its blocks are deleted unless other data on this origin,
 * such as a user's file with the same content, needs them. If the key-value
 * store already has a valid record, that one wins. A different legacy DID
 * is kept separately under the same key as in tc-chat.
 */
import { sha256Hex } from './crypto.js'
import { didIdentityMirrorKey, ensureDidIdentity, loadStoredDidIdentity, parseStoredDidIdentity, type DidIdentity } from './didIdentity.js'

/** Nothing here may involve peers. Reads must throw on failure; undefined means "does not exist". */
export type SharedIdentityStore = {
  readRecord: (key: string) => Promise<Uint8Array | undefined>
  writeRecord: (key: string, bytes: Uint8Array) => Promise<void>
  readLegacyFile: (cid: string) => Promise<Uint8Array | undefined>
  /** Keeps the blocks when anything else uses them, and throws when that cannot be checked. */
  deleteLegacyRecord: (cid: string) => Promise<void>
}

type JsonStorage = Pick<Storage, 'getItem' | 'setItem'>
type Locks = Pick<LockManager, 'request'>

/** Shared (non app-namespaced) localStorage key: sharedDidIdentityKvPointer, or the CID that earlier versions stored. */
export const sharedDidIdentityCidKey = 'tc-shared-did-identity-cid-v1'
/** mistlib key-value entry with the shared record. */
export const sharedDidIdentityKvKey = 'tc-shared-did-identity-v1'
export const sharedDidIdentityKvPointer = `kv:${sharedDidIdentityKvKey}`

/** Mirrors of the other apps on this origin, in mistseed's order. */
const otherMirrorKeys = ['tc-linkai', 'tc-chat', 'tc-vrm-viewer', 'tc-news', 'tc-vrsns2', 'tc-town', 'tc-lingo'].map((app) => `${app}-did-identity-v1`)

/** How long to wait for another tab or app that is moving the record. */
const lockTimeoutMs = 30_000

const jsonEncoder = new TextEncoder()
const jsonDecoder = new TextDecoder()

/**
 * The identity to run with. Without a local mirror the shared record is looked
 * up first, so that a new install joins the DID the other apps already use.
 * Throws when a shared record is known to exist but cannot be read, or is lost
 * together with every mirror: minting another DID then would split this app
 * from the others for good, or replace the DID of all of them.
 */
export async function resolveDidIdentity(store: SharedIdentityStore, storage: JsonStorage = localStorage, locks = browserLocks()): Promise<DidIdentity> {
  return loadStoredDidIdentity(storage) ?? withRecordLock(locks, async () => {
    if (!loadStoredDidIdentity(storage)) {
      try {
        const shared = await readSharedIdentity(store, storage)
        // Another tab may have stored a mirror in the meantime; ensureDidIdentity below returns it.
        if (shared && !loadStoredDidIdentity(storage)) storage.setItem(didIdentityMirrorKey, JSON.stringify(shared))
      } catch (error) {
        if (storage.getItem(sharedDidIdentityCidKey)?.trim()) throw error
        console.warn('tc-storage: shared DID identity is unavailable', error)
      }
      // Read the pointer only now: another app may have written it in the meantime.
      if (!loadStoredDidIdentity(storage) && storage.getItem(sharedDidIdentityCidKey)?.trim()) {
        const other = otherMirrorKeys.map((key) => parseStoredDidIdentity(storage.getItem(key))).find(Boolean)
        if (!other) throw new Error('共有IDの鍵がこのブラウザに見つかりません。新しいIDは作成していません。ほかのTCアプリを開いて鍵が復旧した場合は、このページを再読み込みしてください')
        storage.setItem(didIdentityMirrorKey, JSON.stringify(other))
      }
    }
    return ensureDidIdentity(storage)
  })
}

/** Moves an old record and publishes the local identity if there is none. Never throws; safe to fire and forget. */
export async function reconcileSharedDidIdentity(store: SharedIdentityStore, storage: JsonStorage = localStorage, locks = browserLocks()): Promise<void> {
  try {
    await withRecordLock(locks, async () => {
      const shared = await readSharedIdentity(store, storage)
      // Read only now: another app may have replaced the DID, and the old one must not be published again.
      const local = loadStoredDidIdentity(storage)
      if (!local) return
      if (!shared) {
        await writeSharedIdentity(store, local)
        storage.setItem(sharedDidIdentityCidKey, sharedDidIdentityKvPointer)
      } else if (shared.did !== local.did) {
        console.warn('tc-storage: the shared DID identity differs from the local one; both are kept')
      }
    })
  } catch (error) {
    console.warn('tc-storage: shared DID identity reconciliation failed', error)
  }
}

function browserLocks(): Locks | undefined {
  return globalThis.navigator?.locks
}

/** One tab or app at a time. Same lock names as tc-lingo (first) and tc-music (second), taken in tc-books' order. */
async function withRecordLock<T>(locks: Locks | undefined, run: () => Promise<T>): Promise<T> {
  if (!locks) return run()
  const options = { signal: AbortSignal.timeout(lockTimeoutMs) }
  return await locks.request(sharedDidIdentityKvKey, options, () => locks.request(sharedDidIdentityCidKey, options, run)) as T
}

async function readSharedIdentity(store: SharedIdentityStore, storage: JsonStorage): Promise<DidIdentity | undefined> {
  const pointer = storage.getItem(sharedDidIdentityCidKey)?.trim()
  const record = await store.readRecord(sharedDidIdentityKvKey)
  const saved = parseRecord(record)
  // There is something, perhaps the only copy of a key: neither replace it nor treat it as missing.
  if (record && !saved) throw new Error('Shared DID identity record is not readable')
  if (pointer === sharedDidIdentityKvPointer) return saved
  const legacyBytes = pointer ? await store.readLegacyFile(pointer) : undefined
  const legacy = parseRecord(legacyBytes)
  const identity = saved ?? legacy
  if (!identity) return undefined
  try {
    if (!saved) await writeSharedIdentity(store, identity)
    else if (legacyBytes && legacy && legacy.did !== saved.did) await retireLegacyRecord(store, legacyBytes)
    // Another app may replace the pointer while this is running; the next start handles that one.
    const isUnchanged = () => (storage.getItem(sharedDidIdentityCidKey)?.trim() || undefined) === (pointer || undefined)
    // The pointer changes last: it is the only way to find the blocks if deleting them has to be retried.
    if (pointer && legacy && isUnchanged()) await store.deleteLegacyRecord(pointer)
    if (isUnchanged()) storage.setItem(sharedDidIdentityCidKey, sharedDidIdentityKvPointer)
  } catch (error) {
    // The identity itself was read; the move is retried on the next start.
    console.warn('tc-storage: failed to move the shared DID identity', error)
  }
  return identity
}

// Hash and preserve the original bytes: parsing and re-encoding can change the record.
async function retireLegacyRecord(store: SharedIdentityStore, bytes: Uint8Array): Promise<void> {
  const key = `tc-retired-did-identity-v1:${await sha256Hex(bytes)}`
  await store.writeRecord(key, bytes)
  const copy = await store.readRecord(key)
  if (copy?.length !== bytes.length || !bytes.every((byte, index) => copy[index] === byte)) {
    throw new Error('Retired DID identity could not be read back intact')
  }
}

/** Returns only after the written record has been read back. */
async function writeSharedIdentity(store: SharedIdentityStore, identity: DidIdentity): Promise<void> {
  await store.writeRecord(sharedDidIdentityKvKey, jsonEncoder.encode(JSON.stringify(identity)))
  if (parseRecord(await store.readRecord(sharedDidIdentityKvKey))?.privateKeyPkcs8 !== identity.privateKeyPkcs8) {
    throw new Error('Shared DID identity could not be read back')
  }
}

function parseRecord(bytes: Uint8Array | undefined): DidIdentity | undefined {
  return bytes && parseStoredDidIdentity(jsonDecoder.decode(bytes))
}
