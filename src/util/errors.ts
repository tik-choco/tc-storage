export function describeError(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (error && typeof error === 'object') {
    try {
      const serialized = JSON.stringify(error)
      if (serialized && serialized !== '{}') return serialized
    } catch {
      // Fall through to the caller's fallback message.
    }
  }
  return fallback
}

/** The contents are fine but not on this device yet. The message tells the user what to do. */
export class RemoteContentError extends Error {}

export class StorageFullError extends RemoteContentError {}

/** Mist can return a string containing the browser's OPFS exception. */
export function isStorageFull(error: unknown): boolean {
  if (error instanceof Error && error.name === 'QuotaExceededError') return true
  return /QuotaExceededError|quota (?:has been )?exceeded|no space left on device|ENOSPC/i.test(describeError(error, ''))
}
