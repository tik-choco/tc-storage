import { fileContentIdentity, type FileRecord } from '../storage/domain.js'
import { sha256Hex } from '../crypto/crypto.js'
import { folderKeyHash } from '../crypto/folderKeyProof.js'
import { dataUrlToBytes } from '../util/zip.js'

// A move can arrive before its part. Keep the old read location through in-memory
// record copies. JSON snapshots, checkpoints and shares omit symbol properties.
const moveSource = Symbol('vault move source')
type MoveSource = Pick<FileRecord, 'folderId' | 'checksum' | 'lastCid' | 'lastShareCid'>
type LocalFile = FileRecord & { [moveSource]?: MoveSource }

export function keepMoveSource(file: LocalFile, before: LocalFile) {
  if (file.checksum !== before.checksum) return
  if (file.folderId !== before.folderId && (before.lastCid || before.lastShareCid || !before[moveSource])) {
    const { folderId, checksum, lastCid, lastShareCid } = before
    file[moveSource] = { folderId, checksum, lastCid, lastShareCid }
  } else if (before[moveSource]?.checksum === file.checksum) {
    file[moveSource] = before[moveSource]
  }
}

export function fileBeforeVaultMove(file: LocalFile): FileRecord | undefined {
  const source = file[moveSource]
  if (source?.checksum === file.checksum) return { ...file, ...source }
}

export async function hasCachedFileBytes(file: FileRecord, cache: Record<string, string>): Promise<boolean> {
  // Inbox writers use file IDs. Preview and reconstructed escrow data use revision IDs.
  for (const dataUrl of new Set([file.dataUrl, cache[fileContentIdentity(file)], cache[file.id]])) {
    if (!dataUrl) continue
    try {
      const bytes = dataUrlToBytes(dataUrl)
      if (bytes.length === file.size && await sha256Hex(bytes) === file.checksum) return true
    } catch { /* An invalid entry must not hide a valid copy in another cache. */ }
  }
  return false
}

// The normal writer pins encrypted file bundles in mist. Keep the CID of an installed
// vault part local: encrypting the same plaintext on two devices yields different CIDs.
// Publishing those CIDs as edits would repeatedly change the workspace on restore.
function locator(file: FileRecord, passphrase: string) {
  return 'tc-storage:vault-content:' + folderKeyHash(file.folderId, passphrase) + ':' + file.checksum
}
export function restoredFileCid(file: FileRecord, passphrase?: string): string | null {
  if (!passphrase) return null
  try { return localStorage.getItem(locator(file, passphrase)) } catch { return null }
}
export function rememberRestoredFile(file: FileRecord, passphrase: string, cid: string) {
  localStorage.setItem(locator(file, passphrase), cid)
}
export function forgetRestoredFile(file: FileRecord, passphrase: string) {
  try { localStorage.removeItem(locator(file, passphrase)) } catch { /* An unpinned CID is not used again. */ }
}
