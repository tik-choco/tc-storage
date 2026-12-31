import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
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
const pinsFile = 'm_70696e73'
const kvFile = (key: string) => `m_${Buffer.from(key).toString('hex')}`
const browserGlobals = ['navigator', 'localStorage', 'indexedDB'] as const
const globalDescriptors = browserGlobals.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
const originalWarn = console.warn

afterEach(() => {
  console.warn = originalWarn
  for (const [name, descriptor] of globalDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else Reflect.deleteProperty(globalThis, name)
  }
})

/** The manifest that mistlib writes for a file of one chunk (CBOR). */
function manifest(name: string, size: number, chunk = chunkCid): Uint8Array {
  const text = (value: string) => [...(value.length < 24 ? [0x60 + value.length] : [0x78, value.length]), ...encoder.encode(value)]
  const length = size < 256 ? [0x18, size] : [0x19, size >> 8, size & 255]
  return Uint8Array.from([0xa3, ...text('name'), ...text(name), ...text('size'), ...length, ...text('chunks'), 0x81, ...text(chunk)])
}

/** The parts of IndexedDB that the check uses. Databases are { name: { store: [key, value][] } }. */
function fakeIndexedDb(databases: Record<string, Record<string, [unknown, unknown][]>>, failures: { database: boolean }) {
  const request = (result: () => unknown) => {
    const pending = { result: undefined as unknown, error: undefined as unknown, onsuccess: undefined as undefined | (() => void), onerror: undefined as undefined | (() => void) }
    const settle = () => queueMicrotask(() => {
      try {
        pending.result = result()
      } catch (error) {
        pending.error = error
        pending.onerror?.()
        return
      }
      pending.onsuccess?.()
    })
    settle()
    return { pending, settle }
  }
  return {
    databases: async () => Object.keys(databases).map((name) => ({ name, version: 1 })),
    open: (name: string) => request(() => {
      if (failures.database) throw new DOMException('broken', 'UnknownError')
      return {
        objectStoreNames: Object.keys(databases[name]),
        close: () => undefined,
        transaction: (store: string) => ({ objectStore: () => ({ openCursor: () => {
          let index = 0
          const { pending, settle } = request(() => {
            const entry = databases[name][store][index]
            return entry ? { key: entry[0], value: entry[1], continue: () => { index += 1; settle() } } : null
          })
          return pending
        } }) }),
      }
    }).pending,
  }
}

/** A browser origin: localStorage, mistlib's key-value store, and the OPFS files of its blocks. */
function fakeOrigin(options: { pointer?: string; mirror?: DidIdentity; kv?: DidIdentity; blocks?: DidIdentity | Uint8Array } = {}) {
  const local = new Map<string, string>()
  if (options.pointer) local.set(sharedDidIdentityCidKey, options.pointer)
  if (options.mirror) local.set(mirrorKey, JSON.stringify(options.mirror))
  const kv = new Map<string, Uint8Array>()
  if (options.kv) kv.set(sharedDidIdentityKvKey, encoder.encode(JSON.stringify(options.kv)))
  const files = new Map<string, Uint8Array>()
  /** Everything in mistlib-meta except the entries of `kv`. */
  const meta = new Map<string, Uint8Array>()
  /** Blocks that were stored just now; all others are a minute old. */
  const recent = new Set<string>()
  if (options.blocks) {
    const record = options.blocks instanceof Uint8Array ? options.blocks : encoder.encode(JSON.stringify(options.blocks))
    files.set(chunkCid, record)
    files.set(rootCid, manifest('did-identity.json', record.length))
    // Older versions always pinned the record that they shared.
    meta.set(pinsFile, encoder.encode(JSON.stringify({ v: 1, roots: { [rootCid]: {} } })))
    recent.add(rootCid)
  }
  const failures = { read: false, write: false, dropWrites: false, corruptWrites: false, openBlock: false, remove: false, database: false, file: '' }
  const removed: string[] = []
  const directory = (entries: () => Map<string, Uint8Array>) => ({
    keys: async function* () { yield* [...entries().keys()] },
    getFileHandle: async (name: string) => {
      if (failures.file === name || (failures.openBlock && name.startsWith('baf'))) throw new DOMException('busy', 'NotReadableError')
      const content = entries().get(name)
      if (!content) throw new DOMException('missing', 'NotFoundError')
      return { getFile: async () => new File([content.slice()], name, { lastModified: Date.now() - (recent.has(name) ? 0 : 60_000) }) }
    },
    removeEntry: async (name: string) => {
      if (failures.remove) throw new DOMException('locked', 'NoModificationAllowedError')
      removed.push(name)
      entries().delete(name)
    },
  })
  const directories: Record<string, unknown> = {
    'mistlib-blocks': directory(() => files),
    'mistlib-meta': directory(() => new Map([...meta, ...[...kv].map(([key, bytes]) => [kvFile(key), bytes] as const)])),
  }
  const databases: Record<string, Record<string, [unknown, unknown][]>> = {}
  const indexedDb = fakeIndexedDb(databases, failures)
  const root = { getDirectoryHandle: async (name: string) => {
    if (!directories[name]) throw new DOMException('missing', 'NotFoundError')
    return directories[name]
  } }
  const globals = {
    navigator: { storage: { getDirectory: async () => root } },
    localStorage: {
      get length() { return local.size },
      key: (index: number) => [...local.keys()][index] ?? null,
      getItem: (key: string) => local.get(key) ?? null,
    },
    indexedDB: indexedDb,
  }
  for (const name of browserGlobals) Object.defineProperty(globalThis, name, { configurable: true, value: globals[name] })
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
      if (failures.dropWrites) return
      // Same length and identity, different bytes.
      const copy = bytes.slice()
      if (failures.corruptWrites) copy[copy.length - 1] = 0x20
      kv.set(key, copy)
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
    databases,
    indexedDb,
    files,
    failures,
    kv,
    meta,
    recent,
    removed,
    locks,
    store,
    storage,
    /** Attempts to write to the key-value store. */
    writes,
    snapshot: () => ({ local: new Map(local), kv: new Map(kv), files: new Map(files), meta: new Map(meta) }),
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

test('shared DID: the KV record wins and the exact bytes of a different legacy DID are retired', async () => {
  const shared = await createDidIdentity()
  const legacy = await createDidIdentity()
  const bytes = encoder.encode(JSON.stringify(legacy, null, 2) + '\n')
  const origin = fakeOrigin({ pointer: rootCid, kv: shared, blocks: bytes })
  const key = `tc-retired-did-identity-v1:${createHash('sha256').update(bytes).digest('hex')}`
  assert.deepEqual(await origin.start(), shared)
  assert.equal(origin.kvDid(), shared.did)
  assert.deepEqual(origin.writes, [key])
  assert.deepEqual(origin.kv.get(key), bytes)
  assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
  assert.equal(origin.files.size, 0)
})

test('shared DID: a failed or inexact retired copy keeps the legacy blocks and pointer for retry', async () => {
  const shared = await createDidIdentity()
  const bytes = encoder.encode(JSON.stringify(await createDidIdentity()) + '\n')
  for (const failure of ['write', 'dropWrites', 'corruptWrites'] as const) {
    const origin = fakeOrigin({ pointer: rootCid, mirror: shared, kv: shared, blocks: bytes })
    const files = new Map(origin.files)
    origin.failures[failure] = true
    assert.deepEqual(await origin.start(), shared)
    assert.equal(origin.pointer(), rootCid, failure)
    assert.deepEqual(origin.files, files, failure)
    assert.equal(origin.kvDid(), shared.did)
    origin.failures[failure] = false
    assert.deepEqual(await origin.start(), shared)
    assert.equal(origin.files.size, 0)
    assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
  }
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

const otherRoot = `bafyrei${'c'.repeat(52)}`
const otherChunk = `bafkrei${'d'.repeat(52)}`
const nextChunk = `bafkrei${'f'.repeat(52)}`
/** A large file whose chunks end inside a CID, `at` characters into it. */
const cutCid = (cid: string, at: number) => ({ files }: Origin) => {
  files.set(otherChunk, encoder.encode(`link: ${cid.slice(0, at)}`))
  files.set(nextChunk, encoder.encode(`${cid.slice(at)} end`))
}
const pins = (...roots: string[]) => encoder.encode(JSON.stringify({ v: 1, roots: Object.fromEntries(roots.map((root) => [root, {}])) }))

type Origin = ReturnType<typeof fakeOrigin>
const references: Record<string, (origin: Origin) => void> = {
  'a user file with the same content': ({ files }) => files.set(otherRoot, manifest('my-backup.json', files.get(chunkCid)!.length)),
  'a user file with the chunk among others': ({ files }) => files.set(otherRoot, encoder.encode(`\u0082x;${chunkCid}x;${otherChunk}`)),
  'a pin of another manifest of the record': ({ files, meta }) => {
    files.set(otherRoot, manifest('tc-shared', files.get(chunkCid)!.length))
    meta.set(pinsFile, pins(rootCid, otherRoot))
  },
  'a pin of the chunk': ({ meta }) => meta.set(pinsFile, pins(rootCid, chunkCid)),
  'a key-value entry': ({ kv }) => kv.set('tc-example', encoder.encode(`{"file":"${rootCid}"}`)),
  'the key of a key-value entry': ({ kv }) => kv.set(`tc-example:${rootCid}`, encoder.encode('1')),
  'a localStorage value': ({ storage }) => storage.setItem('tc-example', `{"file":"${rootCid}"}`),
  'a localStorage key': ({ storage }) => storage.setItem(`tc-example:${chunkCid}`, '1'),
  'the content of another block': ({ files }) => files.set(otherChunk, encoder.encode(`link: ${rootCid}`)),
  'the content of another block, cut early in the CID': cutCid(rootCid, 12),
  'the content of another block, cut in the middle of the CID': cutCid(chunkCid, 30),
  'the content of another block, cut late in the CID': cutCid(chunkCid, 50),
  'an IndexedDB database with an empty name': ({ databases }) => { databases[''] = { files: [[1, { cid: chunkCid }]] } },
  'an IndexedDB key': ({ databases }) => { databases.example = { empty: [], files: [['other', 1], [['file', chunkCid], 1]] } },
  'an IndexedDB value': ({ databases }) => { databases.example = { files: [[1, { list: [null, { cid: rootCid }] }]] } },
  'an IndexedDB Map': ({ databases }) => { databases.example = { files: [[1, new Map([[rootCid, 1]])]] } },
  'an IndexedDB Set': ({ databases }) => { databases.example = { files: [[1, new Set([chunkCid])]] } },
  'IndexedDB bytes': ({ databases }) => { databases.example = { files: [[1, { bytes: encoder.encode(`x${chunkCid}`) }]] } },
  'an IndexedDB Blob': ({ databases }) => { databases.example = { files: [[1, { blob: new Blob([`x${rootCid}`]) }]] } },
}

for (const [name, refer] of Object.entries(references)) {
  test(`shared DID: the blocks of an old record stay when they are used by ${name}`, async () => {
    const identity = await createDidIdentity()
    const origin = fakeOrigin({ pointer: rootCid, blocks: identity })
    refer(origin)
    const before = origin.snapshot()
    assert.deepEqual(await origin.start(), identity)
    assert.deepEqual(origin.files, before.files)
    assert.deepEqual(origin.meta, before.meta)
    assert.deepEqual(JSON.parse(decoder.decode(origin.files.get(chunkCid))), identity)
    assert.equal(origin.kvDid(), identity.did)
    assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
    assert.deepEqual(await origin.start(), identity)
    assert.deepEqual(origin.files, before.files)
  })
}

test('shared DID: unrelated data does not keep the key, and all manifests of the record are deleted after its chunk', async () => {
  const identity = await createDidIdentity()
  const origin = fakeOrigin({ pointer: rootCid, blocks: identity })
  origin.files.set(otherRoot, manifest('tc-shared', origin.files.get(chunkCid)!.length))
  const userRoot = `bafyrei${'e'.repeat(52)}`
  const userFile = manifest('notes.txt', 40, otherChunk)
  origin.files.set(userRoot, userFile)
  origin.files.set(otherChunk, encoder.encode('unrelated'))
  origin.meta.set(pinsFile, pins(rootCid, userRoot))
  origin.storage.setItem('tc-example', userRoot)
  origin.databases.example = { files: [[1, { cid: userRoot, blob: new Blob(['unrelated']) }]] }
  assert.deepEqual(await origin.start(), identity)
  assert.deepEqual(origin.removed, [chunkCid, rootCid, otherRoot])
  assert.deepEqual([...origin.files.keys()].sort(), [otherChunk, userRoot].sort())
  assert.equal(origin.pointer(), sharedDidIdentityKvPointer)
})

test("shared DID: mistseed's list of old records does not keep the key", async () => {
  const identity = await createDidIdentity()
  const listKey = 'tc-shared-did-identity-old-cids-v1'
  const list = JSON.stringify([rootCid])
  const origin = fakeOrigin({ pointer: rootCid, blocks: identity })
  origin.storage.setItem(listKey, list)
  origin.databases[''] = { files: [[1, 'unrelated']] }
  assert.deepEqual(await origin.start(), identity)
  assert.equal(origin.files.size, 0)
  assert.equal(origin.storage.getItem(listKey), list)
  assert.equal(origin.pointer(), sharedDidIdentityKvPointer)

  // Any other reference still counts.
  const used = fakeOrigin({ pointer: rootCid, blocks: identity })
  used.storage.setItem(listKey, list)
  used.storage.setItem('tc-example', rootCid)
  assert.deepEqual(await used.start(), identity)
  assert.equal(used.files.size, 2)
})

test('shared DID: nothing changes while the use of the blocks cannot be checked', async () => {
  const identity = await createDidIdentity()
  const obstacles: Record<string, (origin: Origin) => () => void> = {
    'unreadable pins': ({ failures }) => { failures.file = pinsFile; return () => { failures.file = '' } },
    'unknown pins': ({ meta }) => { meta.set(pinsFile, encoder.encode('{"v":2}')); return () => { meta.set(pinsFile, pins(rootCid)) } },
    'unreadable manifest': ({ files, failures }) => {
      files.set(otherRoot, manifest('notes.txt', 40, otherChunk))
      failures.file = otherRoot
      return () => { failures.file = ''; files.delete(otherRoot) }
    },
    'unreadable block': ({ files, failures }) => {
      files.set(otherChunk, encoder.encode('unrelated'))
      failures.file = otherChunk
      return () => { failures.file = ''; files.delete(otherChunk) }
    },
    'unreadable database': ({ databases, failures }) => {
      databases.example = { files: [] }
      failures.database = true
      return () => { failures.database = false }
    },
    'database without a name': ({ indexedDb }) => {
      const { databases } = indexedDb
      indexedDb.databases = async () => [{ name: undefined as unknown as string, version: 1 }]
      return () => { indexedDb.databases = databases }
    },
    'record that is still being stored': ({ files, recent }) => {
      files.set(otherRoot, manifest('tc-shared', files.get(chunkCid)!.length))
      recent.add(otherRoot)
      return () => { recent.delete(otherRoot) }
    },
  }
  for (const [name, obstruct] of Object.entries(obstacles)) {
    const origin = fakeOrigin({ pointer: rootCid, blocks: identity })
    const recover = obstruct(origin)
    const files = new Map(origin.files)
    for (let start = 0; start < 2; start += 1) {
      assert.deepEqual(await origin.start(), identity, name)
      assert.deepEqual(origin.files, files, name)
      assert.equal(origin.pointer(), rootCid, name)
    }
    recover()
    assert.deepEqual(await origin.start(), identity, name)
    assert.equal(origin.files.size, 0, name)
    assert.equal(origin.pointer(), sharedDidIdentityKvPointer, name)
  }
})

test('shared DID: a change during the slow check keeps the blocks', async () => {
  const identity = await createDidIdentity()
  const changes: Record<string, (origin: Origin) => void> = {
    ...references,
    'another pointer': ({ storage }) => storage.setItem(sharedDidIdentityCidKey, otherRoot),
  }
  // Content that is only searched once is not looked at again.
  for (const name of Object.keys(changes)) if (name.includes('IndexedDB') || name.includes('content of another')) delete changes[name]
  for (const [name, change] of Object.entries(changes)) {
    const origin = fakeOrigin({ pointer: rootCid, mirror: identity, blocks: identity })
    let files = new Map<string, Uint8Array>()
    origin.indexedDb.databases = async () => {
      change(origin)
      files = new Map(origin.files)
      return []
    }
    await reconcileSharedDidIdentity(origin.store, origin.storage, origin.locks)
    assert.ok(files.size >= 2, name)
    assert.deepEqual(origin.files, files, name)
    assert.equal(origin.pointer(), name === 'another pointer' ? otherRoot : sharedDidIdentityKvPointer, name)
  }
})
