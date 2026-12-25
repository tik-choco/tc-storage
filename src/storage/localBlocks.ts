/**
 * Reads and deletes small files that mistlib stored on this origin, without involving peers.
 * mistlib itself has no local-only lookup. Same block layout as mistseed's local-blocks.
 */
const blockDirectory = 'mistlib-blocks'
const cidPattern = /^baf[a-z2-7]{20,80}$/
/** A CIDv1 of raw bytes with SHA-256, as a manifest lists its chunks. */
const chunkCidPattern = /bafkrei[a-z2-7]{52}/g

/** Only "it does not exist" counts as missing; a failed read must not look like an absent block. */
async function unlessMissing<T>(operation: () => Promise<T>): Promise<T | undefined> {
  try {
    return await operation()
  } catch (error) {
    if ((error as { name?: unknown } | null)?.name === 'NotFoundError') return undefined
    throw error
  }
}

async function openBlocks(): Promise<FileSystemDirectoryHandle | undefined> {
  const root = await navigator.storage.getDirectory()
  return unlessMissing(() => root.getDirectoryHandle(blockDirectory))
}

function readBlock(directory: FileSystemDirectoryHandle, cid: string): Promise<Uint8Array | undefined> {
  return unlessMissing(async () => new Uint8Array(await (await (await directory.getFileHandle(cid)).getFile()).arrayBuffer()))
}

/** The only chunk that the manifest `cid` lists; undefined for anything larger. */
async function findSingleChunk(directory: FileSystemDirectoryHandle, cid: string): Promise<string | undefined> {
  const manifest = cidPattern.test(cid) ? await readBlock(directory, cid) : undefined
  const chunks = manifest && new TextDecoder('latin1').decode(manifest).match(chunkCidPattern)
  return chunks?.length === 1 ? chunks[0] : undefined
}

/** Content of a stored single-chunk file, or undefined when it is not on this device. */
export async function readLocalFile(cid: string): Promise<Uint8Array | undefined> {
  const directory = await openBlocks()
  const chunk = directory && await findSingleChunk(directory, cid)
  return chunk ? readBlock(directory, chunk) : undefined
}

export async function deleteLocalFile(cid: string): Promise<void> {
  const directory = await openBlocks()
  const chunk = directory && await findSingleChunk(directory, cid)
  if (!chunk) return
  // The content first: the manifest is still needed to find it if this has to be retried.
  for (const name of [chunk, cid]) await unlessMissing(() => directory.removeEntry(name))
}
