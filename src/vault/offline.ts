import type { FileRecord, FolderRecord } from '../storage/domain.js'

// Which items this device keeps ready without a connection. Never synced.
const store = 'tc-storage:offline-items-v1'
const listeners = new Set<() => void>()

export function readOfflineItems(): Set<string> {
  try {
    const ids: unknown = JSON.parse(globalThis.localStorage?.getItem(store) ?? '[]')
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [])
  } catch { return new Set() }
}

/** Returns false when the browser refused to remember the choice. */
export function setOfflineItem(id: string, on: boolean): boolean {
  const ids = readOfflineItems()
  if (on) ids.add(id)
  else ids.delete(id)
  try { localStorage.setItem(store, JSON.stringify([...ids])) } catch { return false }
  for (const listener of listeners) listener()
  return true
}

export function subscribeOfflineItems(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

/** A folder choice covers everything below it. */
export function isKeptOffline(item: Pick<FileRecord, 'id' | 'folderId'>, folders: FolderRecord[], ids = readOfflineItems()): boolean {
  if (ids.size === 0) return false
  if (ids.has(item.id)) return true
  const seen = new Set<string>()
  let id: string | null = item.folderId
  while (id && !seen.has(id)) {
    if (ids.has(id)) return true
    seen.add(id)
    id = folders.find((folder) => folder.id === id)?.parentId ?? null
  }
  return false
}
