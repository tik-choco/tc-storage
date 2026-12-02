import type { FolderRecord } from '../storage/domain.js'
import { normalizeStringRecord } from '../storage/storageRecords.js'
import { vaultText } from './i18n.js'

type Keys = Record<string, string>
const seenStore = 'tc-storage:vault-seen-folder-keys-v1'

// Export history is separate from the keys used to open local folders.
export function readSeenFolderKeys(): Keys {
  try {
    return normalizeStringRecord(JSON.parse(globalThis.localStorage?.getItem(seenStore) ?? '{}'))
  } catch { throw new Error(vaultText().persistKeys) }
}

export function mergeFolderKeys(local: Keys, incoming: Keys): Keys {
  const keys = { ...local }
  for (const [id, key] of Object.entries(incoming)) {
    if (key.trim() && (!Object.hasOwn(keys, id) || !keys[id].trim() || key < keys[id])) keys[id] = key
  }
  return keys
}

export function rememberVaultKeys(incoming: Keys) {
  const seen = readSeenFolderKeys()
  const next = mergeFolderKeys(seen, incoming)
  if (Object.keys(incoming).some(id => seen[id] !== next[id])) localStorage.setItem(seenStore, JSON.stringify(next))
}

export function addVaultKeys(active: Keys, folders: FolderRecord[], incoming: Keys): Keys {
  const additions: Keys = {}
  for (const { id } of folders) {
    if (!active[id] && incoming[id]) additions[id] = incoming[id]
  }
  return Object.keys(additions).length ? { ...active, ...additions } : active
}
