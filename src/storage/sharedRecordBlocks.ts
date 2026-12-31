/**
 * Deletes the blocks of a shared DID identity record that was moved to the key-value store.
 *
 * Blocks are addressed by their content, so a user's file with the same bytes (a backup of the record under
 * another name, for example) shares the chunk with the record. The blocks are therefore deleted only when nothing
 * else on this origin refers to them. The conditions are those of docs/shared-blocks.md in tik-choco/mistseed.
 *
 * Everything is read from this device directly. storage_kv_get reports an entry that it cannot open as absent, and
 * storage_unpin writes back the list of pins as this tab knows it, which loses the pins of other tabs.
 */
import { sharedDidIdentityCidKey } from '../crypto/sharedDidIdentity.js'
import { findSingleChunk, openBlocks, openDirectory, readBlock, unlessMissing } from './localBlocks.js'

/** The names under which the tc-* apps stored the record. */
const recordNames = ['tc-shared', 'did-identity.json']
/** mistseed's list of records that it checks again later. It needs none of their blocks. */
const oldCidsKey = 'tc-shared-did-identity-old-cids-v1'
const metaDirectory = 'mistlib-meta'
/** mistlib's file for the key-value entry "pins". */
const pinsFile = 'm_70696e73'
/** mistlib writes the chunk, the manifest and the pin, and the app its reference after that. */
const settledMs = 10_000
/** Opening a database waits, possibly forever, for another tab that is upgrading or deleting it. */
const openTimeoutMs = 10_000
const parallel = 16

const latin1 = new TextDecoder('latin1')
const utf8 = new TextDecoder()

const toHex = (text: string) => [...new TextEncoder().encode(text)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
/** Both halves of each text: a CID may be cut where a file continues in its next chunk, which leaves one half whole. */
const halvesOf = (texts: string[]) => texts.flatMap((text) => {
  const middle = Math.ceil(text.length / 2)
  return [text.slice(0, middle), text.slice(middle)]
})
const mentions = (text: string, halves: string[]) => halves.some((half) => text.includes(half))

/**
 * Deletes the record while the shared pointer still refers to its manifest `root`. Keeps every block when anything
 * else needs one of them. Throws, before anything is deleted, when that cannot be checked.
 */
export async function deleteSharedRecord(root: string): Promise<void> {
  const directory = await openBlocks()
  const chunk = directory && await findSingleChunk(directory, root)
  if (!directory || !chunk) return
  const findUnused = async () => {
    if (localStorage.getItem(sharedDidIdentityCidKey)?.trim() !== root) return []
    const manifests = await findRecordManifests(directory, root, chunk)
    const cids = [chunk, ...manifests]
    return manifests.includes(root) && !await isReferenced(cids, root) ? cids : []
  }
  const cids = await findUnused()
  if (!cids.length || await isMentionedInContent(directory, cids)) return
  // That took a while, and older apps and tabs do not know the lock that the caller holds.
  if ((await findUnused()).join() !== cids.join()) return
  // The content first: the manifest is still needed to find it if this has to be retried.
  for (const cid of cids) await unlessMissing(() => directory.removeEntry(cid))
}

async function forEachParallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  await Promise.all(Array.from({ length: parallel }, async () => {
    while (next < items.length) await work(items[next++])
  }))
}

async function fileNames(directory: FileSystemDirectoryHandle, prefix: string): Promise<string[]> {
  const names: string[] = []
  for await (const name of directory.keys()) if (name.startsWith(prefix)) names.push(name)
  return names
}

/** The manifest that mistlib writes for a file of one chunk (CBOR), as latin1 text. */
function manifestOf(name: string, size: number, chunk: string): string {
  const text = (value: string) => (value.length < 24 ? String.fromCharCode(0x60 + value.length) : `\x78${String.fromCharCode(value.length)}`) + value
  const length = size < 256 ? `\x18${String.fromCharCode(size)}` : `\x19${String.fromCharCode(size >> 8, size & 255)}`
  const cbor = `\xa3${text('name')}${text(name)}${text('size')}${length}${text('chunks')}\x81${text(chunk)}`
  return latin1.decode(Uint8Array.from(cbor, (char) => char.charCodeAt(0)))
}

/** The manifests of the record, or none when any other file uses the chunk. */
async function findRecordManifests(directory: FileSystemDirectoryHandle, root: string, chunk: string): Promise<string[]> {
  const size = (await readBlock(directory, chunk))?.length
  if (!size) return []
  const expected = recordNames.map((name) => manifestOf(name, size, chunk))
  const manifests: string[] = []
  let foreign = false
  let unsettled = false
  await forEachParallel(await fileNames(directory, 'bafyrei'), async (cid) => {
    const file = foreign ? undefined : await unlessMissing(async () => (await directory.getFileHandle(cid)).getFile())
    const content = file && latin1.decode(await file.arrayBuffer())
    if (!content?.includes(chunk)) return
    if (!expected.includes(content)) foreign = true
    else if (cid !== root && Date.now() - file!.lastModified < settledMs) unsettled = true
    else manifests.push(cid)
  })
  if (foreign) return []
  // Its pin or pointer may not be written yet, so this is not the time to decide.
  if (unsettled) throw new Error('The shared DID identity record is being stored by another app')
  return manifests.sort()
}

/**
 * Whether localStorage or the key-value store, including the pins, names one of the CIDs. The shared pointer, mistseed's
 * list and the pin of `root` itself do not count: older versions of tc-storage pinned every record that they shared.
 */
async function isReferenced(cids: string[], root: string): Promise<boolean> {
  const halves = halvesOf(cids)
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index) ?? ''
    if (key === sharedDidIdentityCidKey || key === oldCidsKey) continue
    if (mentions(`${key}\n${localStorage.getItem(key) ?? ''}`, halves)) return true
  }
  const directory = await openDirectory(metaDirectory)
  // The record itself was just written there.
  if (!directory) throw new Error('The key-value store of mistlib was not found')
  const hexHalves = halves.map(toHex)
  let referenced = false
  await forEachParallel(await fileNames(directory, 'm_'), async (name) => {
    const bytes = referenced ? undefined : await readBlock(directory, name)
    if (!bytes) return
    const text = name === pinsFile ? otherPins(bytes, root) : latin1.decode(bytes)
    if (mentions(name, hexHalves) || mentions(text, halves)) referenced = true
  })
  return referenced
}

function otherPins(bytes: Uint8Array, root: string): string {
  const pins = JSON.parse(utf8.decode(bytes)) as { v?: unknown; roots?: unknown } | null
  const roots = pins?.roots
  if (pins?.v !== 1 || typeof roots !== 'object' || !roots || Array.isArray(roots)) throw new Error('The pins of mistlib cannot be read')
  delete (roots as Record<string, unknown>)[root]
  return JSON.stringify(pins)
}

/** Whether another block or an IndexedDB entry of any app names one of the CIDs. Slow, but normally runs once per device. */
async function isMentionedInContent(directory: FileSystemDirectoryHandle, cids: string[]): Promise<boolean> {
  const halves = halvesOf(cids)
  let mentioned = false
  await forEachParallel(await fileNames(directory, 'baf'), async (name) => {
    const bytes = mentioned || cids.includes(name) ? undefined : await readBlock(directory, name)
    if (bytes && mentions(latin1.decode(bytes), halves)) mentioned = true
  })
  if (mentioned) return true
  for (const { name } of await indexedDB.databases()) {
    // An empty name is a valid one.
    if (name === undefined) throw new Error('An IndexedDB database without a name cannot be checked')
    if (await databaseMentions(name, halves)) return true
  }
  return false
}

function openDatabase(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      reject(new Error('An IndexedDB database could not be opened in time'))
    }, openTimeoutMs)
    const request = indexedDB.open(name)
    // Deleted since it was listed: do not create it again.
    request.onupgradeneeded = () => request.transaction?.abort()
    request.onsuccess = () => {
      clearTimeout(timer)
      if (expired) request.result.close()
      else resolve(request.result)
    }
    request.onerror = () => {
      clearTimeout(timer)
      reject(request.error)
    }
  })
}

async function databaseMentions(name: string, halves: string[]): Promise<boolean> {
  const database = await openDatabase(name)
  // Never hold up another tab. Reading on fails then, and the check is repeated on the next start.
  database.onversionchange = () => database.close()
  const blobs: Blob[] = []
  try {
    for (const store of database.objectStoreNames) {
      if (await storeMentions(database, store, halves, blobs)) return true
    }
    for (const blob of blobs) if (mentions(latin1.decode(await blob.arrayBuffer()), halves)) return true
    return false
  } finally {
    database.close()
  }
}

/** Blobs can only be read asynchronously, which would end the transaction; they are collected in `blobs`. */
function storeMentions(database: IDBDatabase, store: string, halves: string[], blobs: Blob[]): Promise<boolean> {
  const seen = new Set<object>()
  const search = (value: unknown): boolean => {
    if (typeof value === 'string') return mentions(value, halves)
    if (typeof value !== 'object' || value === null || seen.has(value)) return false
    seen.add(value)
    if (value instanceof Blob) {
      blobs.push(value)
      return value instanceof File && mentions(value.name, halves)
    }
    if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return mentions(latin1.decode(value as ArrayBuffer), halves)
    if (value instanceof Map || value instanceof Set) return [...value].some(search)
    return Object.entries(value).some(([key, entry]) => mentions(key, halves) || search(entry))
  }
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(store)
    transaction.onabort = () => reject(transaction.error ?? new Error('Reading IndexedDB was aborted'))
    const request = transaction.objectStore(store).openCursor()
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return resolve(false)
      seen.clear()
      try {
        if (search(cursor.key) || search(cursor.value)) return resolve(true)
        cursor.continue()
      } catch (error) {
        reject(error)
      }
    }
  })
}
