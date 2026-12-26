import { appStateKey, browserStorage, isRecord, SETTINGS_KEY } from '@tik-choco/mistvault'
import { vaultApp } from './onDemand.js'

const key = appStateKey(vaultApp)

// A browser can reopen an old build with the new build's localStorage. Its collector
// would consider every c1 slot unreferenced. Keep those generations in an extension
// of the same atomic, destination-scoped record that v1 preserves but never collects.
// Only the new controller sees them in the normal mistvault inventories.
function inventory(value: string, writing: boolean): string {
  const state = JSON.parse(value)
  if (!isRecord(state) || state.v !== 1) return value
  for (const field of ['parts', 'pendingDeletes']) {
    const extra = 'c1_' + field
    if (writing) {
      const entries = state[field]
      if (!isRecord(entries)) continue
      const chunks = Object.entries(entries).filter(([id]) => id.startsWith('c1:'))
      if (!chunks.length) continue
      state[extra] = Object.fromEntries(chunks)
      for (const [id] of chunks) delete entries[id]
    } else if (isRecord(state[extra])) {
      const entries = state[field] ?? {}
      if (!isRecord(entries)) continue
      for (const [id, part] of Object.entries(state[extra])) {
        if (id.startsWith('c1:')) entries[id] = part
      }
      state[field] = entries
      delete state[extra]
    }
  }
  return JSON.stringify(state)
}

export function vaultStorage(storage = browserStorage()): Storage | undefined {
  if (!storage) return
  return {
    get length() { return storage.length },
    key: index => storage.key(index),
    clear: () => storage.clear(),
    removeItem: name => storage.removeItem(name),
    getItem(name) {
      const value = storage.getItem(name)
      return name === key && value !== null ? inventory(value, false) : value
    },
    setItem(name, value) {
      storage.setItem(name, name === key ? inventory(value, true) : value)
    },
  }
}

// Mistvault filters cross-tab events by Storage object identity. Forward only vault
// changes from the backing store as area-neutral notifications so it rereads the view.
export function watchVaultStorage(storage = browserStorage()) {
  function changed(event: StorageEvent) {
    if (storage && event.storageArea === storage && (event.key === key || event.key === SETTINGS_KEY || event.key === null)) {
      window.dispatchEvent(new StorageEvent('storage', { key }))
    }
  }
  globalThis.window?.addEventListener('storage', changed)
  return () => globalThis.window?.removeEventListener('storage', changed)
}
