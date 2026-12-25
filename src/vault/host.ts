import type { FileRecord, StorageSnapshot } from '../storage/domain.js'
import type { VaultState } from './state.js'

export interface VaultHost {
  getSnapshot(): StorageSnapshot
  snapshot(): VaultState
  applyWorkspace(next: VaultState): void
  appRooms(): string[]
  readFileBytes(file: FileRecord): Promise<Uint8Array>
  hasFileBytes(file: FileRecord): Promise<boolean>
  /** A quick check that does not confirm the stored copy. */
  mayHaveFileBytes(file: FileRecord): boolean
  installFileBytes(file: FileRecord, bytes: Uint8Array): Promise<void>
}

let host: VaultHost | undefined
const waiting = new Set<(host: VaultHost) => void>()
const changes = new Set<() => void>()
const roomChanges = new Set<() => void>()

export function registerVaultHost(next: VaultHost) {
  host = next
  for (const ready of waiting) ready(next)
  waiting.clear()
  notifyVaultRooms()
  return () => {
    if (host === next) { host = undefined; notifyVaultRooms() }
  }
}

// Startup never invents an empty workspace. Once mounted, apply and its change
// notifications run in the controller's synchronous suppression window.
export function withVaultHost<T>(run: (host: VaultHost) => T): T | Promise<T> {
  return host ? run(host) : new Promise<VaultHost>(resolve => waiting.add(resolve)).then(run)
}
export const currentVaultHost = () => host
export const appRoomConflict = (id: string) => !host || host.appRooms().includes(id)
export function subscribeVaultRooms(cb: () => void) { roomChanges.add(cb); return () => roomChanges.delete(cb) }
export function notifyVaultRooms() { for (const cb of roomChanges) cb() }
export function subscribeWorkspace(cb: () => void) { changes.add(cb); return () => changes.delete(cb) }
export function notifyWorkspace() { for (const cb of changes) cb() }
