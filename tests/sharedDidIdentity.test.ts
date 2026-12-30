import assert from 'node:assert/strict'
import { webcrypto } from 'node:crypto'
import { afterEach, test } from 'node:test'
import { createDidIdentity, type DidIdentity } from '../src/crypto/didIdentity.js'
import {
  reconcileSharedDidIdentity,
  resolveDidIdentity,
  sharedDidIdentityCidKey,
  sharedDidIdentityKvKey,
  sharedDidIdentityKvPointer,
} from '../src/crypto/sharedDidIdentity.js'
import { createSharedIdentityStore } from '../src/storage/mistStorage.js'

if (!globalThis.crypto) {
  Object.defineProperty(globalThis, 'crypto', { value: webcrypto })
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const mirrorKey = 'tc-storage-did-identity-v1'
const rootCid = `bafyrei${'b'.repeat(52)}`
const chunkCid = `bafkrei${'a'.repeat(52)}`
const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
const originalWarn = console.warn

afterEach(() => {
  console.warn = originalWarn
  if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor)
  else Reflect.deleteProperty(globalThis, 'navigator')
})

/** A browser origin: localStorage, mistlib's key-value store, and the OPFS files of its blocks. */
function fakeOrigin(options: { pointer?: string; mirror?: DidIdentity; kv?: DidIdentity; blocks?: DidIdentity } = {}) {
  const local = new Map<string, string>()
  if (options.pointer) local.set(sharedDidIdentityCidKey, options.pointer)
  if (options.mirror) local.set(mirrorKey, JSON.stringify(options.mirror))
  const kv = new Map<string, Uint8Array>()
  if (options.kv) kv.set(sharedDidIdentityKvKey, encoder.encode(JSON.stringify(options.kv)))
  const files = new Map<string, Uint8Array>()
  if (options.blocks) {
    files.set(chunkCid, encoder.encode(JSON.stringify(options.blocks)))
    files.set(rootCid, encoder.encode(`dnameqdid-identity.jsonfchunks\u0081x;${chunkCid}`))
  }
  const failures = { read: false, write: false, dropWrites: false, openBlock: false, remove: false }
  const directory = {
    getDirectoryHandle: async () => directory,
    getFileHandle: async (name: string) => {
      if (failures.openBlock) throw new DOMException('busy', 'NotReadableError')
      const content = files.get(name)
      if (!content) throw new DOMException('missing', 'NotFoundError')
      return { getFile: async () => new Blob([content.slice()]) }
    },
    removeEntry: async (name: string) => {
      if (failures.remove) throw new DOMException('locked', 'NoModificationAllowedError')
      files.delete(name)
    },
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { storage: { getDirectory: async () => directory } } })
  console.warn = () => undefined

  const forbidden = async (): Promise<never> => { throw new Error('peer-readable storage must not be used') }
  const peerCalls: string[] = []
  const writes: string[] = []
  const mist = {
    storage_kv_get: async (key: string) => {
      if (failures.read) throw new Error('kv busy')
      return kv.get(key)
    },
    storage_kv_set: async (key: string, bytes: Uint8Array) => {
      writes.push(key)
      if (failures.write) throw new Error('quota')
      if (!failures.dropWrites) kv.set(key, bytes)
    },
  }
  // Any other mistlib call (storage_add*, storage_get, init) is recorded and fails.
  const guarded = new Proxy(mist, {
    get: (target, name, receiver) => {
      if (name in target || name === 'then') return Reflect.get(target, name, receiver)
      peerCalls.push(String(name))
      return forbidden
    },
  })
  const storage = {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => { local.set(key, value) },
  }
  const store = createSharedIdentityStore(async () => guarded)
  // Web Locks: one holder per name, in the order of the requests.
  const held = new Map<string, Promise<unknown>>()
  const locks = {
    request: (name: string, ...args: unknown[]) => {
      const run = args.at(-1) as () => Promise<unknown>
      const result = (held.get(name) ?? Promise.resolve()).then(run)
      held.set(name, result.catch(() => undefined))
      return result
    },
  } as unknown as Pick<LockManager, 'request'>
  return {
    files,
    failures,
    kv,
    locks,
    store,
    storage,
    /** Attempts to write to the key-value store. */
    writes,
    snapshot: () => ({ local: new Map(local), kv: new Map(kv), files: new Map(files) }),
    pointer: () => local.get(sharedDidIdentityCidKey),
    mirrorDid: () => (JSON.parse(local.get(mirrorKey) ?? 'null') as DidIdentity | null)?.did,
    kvDid: () => {
      const bytes = kv.get(sharedDidIdentityKvKey)
      return bytes && (JSON.parse(decoder.decode(bytes)) as DidIdentity).did
    },
    /** What the app does on startup. */
    start: async () => {
      const identity = await resolveDidIdentity(store, storage, locks)
      await reconcileSharedDidIdentity(store, storage, locks)
      assert.deepEqual(peerCalls, [])
      return identity
    },
  }
}

test('shared DID: a new identity is published to the key-value store only', async () => {
  const origin = fakeOrigin()
  const identity = await origin.start()
  assert.equal(origin.kvDid(), identity.did)
  assert.equal(origin.mirrorDid(), identity.did)
  assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
  assert.equal(origin.files.size, 0)
  assert.deepEqual(await origin.start(), identity)
})

test('shared DID: an old record moves to the key-value store with the same DID and its blocks are deleted', async () => {
  const identity = await createDidIdentity()
  const origin = fakeOrigin({ pointer: rootCid, mirror: identity, blocks: identity })
  assert.deepEqual(await origin.start(), identity)
  assert.deepEqual(JSON.parse(decoder.decode(origin.kv.get(sharedDidIdentityKvKey))), identity)
  assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
  assert.equal(origin.files.size, 0)
})

test('shared DID: a new install adopts the shared identity, moved or not', async () => {
  const shared = await createDidIdentity()
  // Created one at a time: each fakeOrigin replaces the OPFS behind `navigator`.
  for (const options of [
    { pointer: rootCid, blocks: shared },
    { pointer: sharedDidIdentityKvPointer, kv: shared },
    { kv: shared },
  ]) {
    const origin = fakeOrigin(options)
    assert.deepEqual(await origin.start(), shared)
    assert.equal(origin.mirrorDid(), shared.did)
    assert.equal(origin.kvDid(), shared.did)
    assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
    assert.equal(origin.files.size, 0)
  }
})

test('shared DID: neither side is overwritten when the shared key differs from the local one', async () => {
  const local = await createDidIdentity()
  const shared = await createDidIdentity()
  const saved = fakeOrigin({ pointer: sharedDidIdentityKvPointer, mirror: local, kv: shared })
  assert.deepEqual(await saved.start(), local)
  assert.equal(saved.mirrorDid(), local.did)
  assert.equal(saved.kvDid(), shared.did)

  const old = fakeOrigin({ pointer: rootCid, mirror: local, blocks: shared })
  assert.deepEqual(await old.start(), local)
  assert.equal(old.mirrorDid(), local.did)
  assert.equal(old.kvDid(), shared.did)
  assert.equal(old.files.size, 0)
})

test('shared DID: the key-value record wins over a CID that an older app put back', async () => {
  const shared = await createDidIdentity()
  const origin = fakeOrigin({ pointer: rootCid, mirror: shared, kv: shared, blocks: await createDidIdentity() })
  assert.deepEqual(await origin.start(), shared)
  assert.equal(origin.kvDid(), shared.did)
  assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
  assert.equal(origin.files.size, 0)
})

test('shared DID: the local identity is published when the blocks of the old record are gone', async () => {
  const local = await createDidIdentity()
  const origin = fakeOrigin({ pointer: rootCid, mirror: local })
  assert.deepEqual(await origin.start(), local)
  assert.equal(origin.kvDid(), local.did)
  assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
})

test('shared DID: a failed read is not an empty store', async () => {
  const local = await createDidIdentity()
  const shared = await createDidIdentity()
  const origin = fakeOrigin({ pointer: sharedDidIdentityKvPointer, mirror: local, kv: shared })
  origin.failures.read = true
  assert.deepEqual(await origin.start(), local)
  assert.equal(origin.kvDid(), shared.did)

  // Without a mirror, minting another DID would split this app from the others.
  const fresh = fakeOrigin({ pointer: sharedDidIdentityKvPointer, kv: shared })
  fresh.failures.read = true
  await assert.rejects(fresh.start(), /kv busy/)
  assert.equal(fresh.mirrorDid(), undefined)
  fresh.failures.read = false
  assert.deepEqual(await fresh.start(), shared)

  // The old record exists but cannot be opened right now.
  const blocked = fakeOrigin({ pointer: rootCid, mirror: local, blocks: shared })
  blocked.failures.openBlock = true
  assert.deepEqual(await blocked.start(), local)
  assert.equal(blocked.kvDid(), undefined)
  assert.equal(blocked.pointer(), rootCid)
})

test('shared DID: a local identity is still minted when nothing shared is known and the store is unavailable', async () => {
  const origin = fakeOrigin()
  origin.failures.read = true
  assert.equal((await origin.start()).did, origin.mirrorDid())
  assert.equal(origin.pointer(), undefined)
})

test('shared DID: a lost key is reported and nothing is minted or written', async () => {
  for (const pointer of [sharedDidIdentityKvPointer, rootCid, ` ${sharedDidIdentityKvPointer}\n`]) {
    const origin = fakeOrigin({ pointer })
    origin.storage.setItem('tc-chat-did-identity-v1', '{"v":2}')
    const before = origin.snapshot()
    for (let start = 0; start < 2; start += 1) {
      await assert.rejects(origin.start(), /共有IDの鍵.*新しいIDは作成していません/)
      assert.deepEqual(origin.snapshot(), before)
    }
    assert.deepEqual(origin.writes, [])
  }
})

test('shared DID: a lost record is restored from the mirror of another app', async () => {
  const chat = await createDidIdentity()
  const lingo = await createDidIdentity()
  for (const pointer of [sharedDidIdentityKvPointer, rootCid]) {
    const origin = fakeOrigin({ pointer })
    origin.storage.setItem('tc-lingo-did-identity-v1', JSON.stringify(lingo))
    origin.storage.setItem('tc-chat-did-identity-v1', JSON.stringify(chat))
    assert.deepEqual(await origin.start(), chat)
    assert.equal(origin.mirrorDid(), chat.did)
    assert.equal(origin.kvDid(), chat.did)
    assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
  }
  // Its own mirror comes first.
  const own = fakeOrigin({ pointer: sharedDidIdentityKvPointer, mirror: lingo })
  own.storage.setItem('tc-chat-did-identity-v1', JSON.stringify(chat))
  assert.deepEqual(await own.start(), lingo)
  assert.equal(own.kvDid(), lingo.did)
})

test('shared DID: a pointer that appears while the record is read stops minting', async () => {
  const origin = fakeOrigin()
  const store = { ...origin.store, readRecord: async () => {
    origin.storage.setItem(sharedDidIdentityCidKey, sharedDidIdentityKvPointer)
    return undefined
  } }
  await assert.rejects(resolveDidIdentity(store, origin.storage, origin.locks), /共有IDの鍵/)
  assert.equal(origin.mirrorDid(), undefined)
  assert.equal(origin.kv.size, 0)
})

test('shared DID: an interrupted move keeps the DID and is finished on the next start', async () => {
  const identity = await createDidIdentity()
  for (const failure of ['write', 'dropWrites', 'remove'] as const) {
    const origin = fakeOrigin({ pointer: rootCid, blocks: identity })
    origin.failures[failure] = true
    assert.deepEqual(await origin.start(), identity, failure)
    assert.equal(origin.files.size, 2, failure)
    assert.equal(origin.pointer(), rootCid, failure)
    origin.failures[failure] = false
    assert.deepEqual(await origin.start(), identity, failure)
    assert.equal(origin.kvDid(), identity.did, failure)
    assert.equal(origin.files.size, 0, failure)
    assert.equal(origin.pointer(), sharedDidIdentityKvPointer, failure)
  }
})

test('shared DID: a record without a creation date never becomes a new one when it is moved or adopted', async () => {
  const { createdAt: _createdAt, ...undated } = await createDidIdentity()
  const origin = fakeOrigin({ pointer: rootCid, blocks: undated as DidIdentity })
  await origin.start()
  const saved = JSON.parse(decoder.decode(origin.kv.get(sharedDidIdentityKvKey))) as DidIdentity
  assert.equal(saved.privateKeyPkcs8, undated.privateKeyPkcs8)
  assert.equal(saved.createdAt, '1970-01-01T00:00:00.000Z')
  assert.equal((JSON.parse(origin.storage.getItem(mirrorKey) ?? '') as DidIdentity).createdAt, saved.createdAt)
})

test('shared DID: a record that cannot be parsed is not replaced', async () => {
  const local = await createDidIdentity()
  for (const options of [{ mirror: local }, { pointer: sharedDidIdentityKvPointer, mirror: local }, { pointer: rootCid, mirror: local, blocks: local }]) {
    const origin = fakeOrigin(options)
    const broken = encoder.encode('{"v":2}')
    origin.kv.set(sharedDidIdentityKvKey, broken)
    assert.deepEqual(await origin.start(), local)
    assert.equal(origin.kv.get(sharedDidIdentityKvKey), broken)
    assert.equal(origin.pointer(), options.pointer)
  }
  const fresh = fakeOrigin({ pointer: sharedDidIdentityKvPointer })
  fresh.kv.set(sharedDidIdentityKvKey, encoder.encode('{"v":2}'))
  await assert.rejects(fresh.start(), /not readable/)
  assert.equal(fresh.mirrorDid(), undefined)
})

test('shared DID: two tabs of a new install end up with the same DID', async () => {
  const origin = fakeOrigin()
  const [first, second] = await Promise.all([origin.start(), origin.start()])
  assert.equal(first.did, second.did)
  assert.equal(origin.kvDid(), first.did)
})

test('shared DID: a replaced DID is used on the next start and the old one is not published again', async () => {
  const old = await createDidIdentity()
  const replacement = await createDidIdentity()
  const origin = fakeOrigin({ pointer: sharedDidIdentityKvPointer, mirror: old })
  // Another app replaces the DID while this one is still waiting for the record.
  const waiting = origin.locks.request(sharedDidIdentityKvKey, async () => undefined)
  const reconciled = reconcileSharedDidIdentity(origin.store, origin.storage, origin.locks)
  origin.storage.setItem(mirrorKey, JSON.stringify(replacement))
  await waiting
  await reconciled
  assert.equal(origin.kvDid(), replacement.did)
  assert.deepEqual(await origin.start(), replacement)
})
