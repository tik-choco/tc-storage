import type { VaultController } from '@tik-choco/mistvault'
import { useEffect, useMemo, useState } from 'preact/hooks'
import type { FileRecord } from '../storage/domain.js'
import { fitsVault, omittedFiles, partId, pendingSaves, subscribePendingSaves, vaultDestination, type PendingSave } from './onDemand.js'
import { subscribeOfflineItems } from './offline.js'

/** Where a file's contents are when that differs from "ready here and on my other devices". */
export type FilePlacement = 'remote' | 'elsewhere' | 'local-only' | PendingSave
export type VaultFiles = { active: boolean; omitted: ReadonlySet<string>; pending?: ReadonlyMap<string, PendingSave> }

export function filePlacement(file: Pick<FileRecord, 'checksum' | 'size'>, options: VaultFiles & { local: boolean; shared: boolean }): FilePlacement | undefined {
  if (!options.active) return undefined
  const pending = options.pending?.get(partId(file))
  if (pending) return pending
  if (!options.local) return fitsVault(file) ? 'remote' : 'elsewhere'
  // Members of a shared folder hold its files too.
  if (options.shared) return undefined
  return !fitsVault(file) || options.omitted.has(partId(file)) ? 'local-only' : undefined
}

function read(): string {
  try { return vaultDestination() ? JSON.stringify({ omitted: omittedFiles(), pending: [...pendingSaves()] }) : '' } catch { return '' }
}

/** The vault reports every transferred part; this only changes when the answer for a file can. */
export function useVaultFiles(vault: Pick<VaultController, 'subscribe'>): VaultFiles {
  const [key, setKey] = useState(read)
  useEffect(() => {
    const update = () => setKey(read())
    update()
    const unsubscribe = vault.subscribe(update)
    const stopPending = subscribePendingSaves(update)
    return () => { unsubscribe(); stopPending() }
  }, [vault])
  return useMemo(() => {
    const { omitted, pending } = key ? JSON.parse(key) : {}
    return { active: Boolean(key), omitted: new Set<string>(omitted), pending: new Map<string, PendingSave>(pending) }
  }, [key])
}

export function useOfflineItemsVersion(): number {
  const [version, setVersion] = useState(0)
  useEffect(() => subscribeOfflineItems(() => setVersion(current => current + 1)), [])
  return version
}
