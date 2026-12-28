import { useRef, useState } from 'preact/hooks'
import { loadFolderAccessGrants } from '../folder/folderAccessGrants.js'
import { createHybridAccessPeers } from '../folder/hybridAccessPeers.js'
import type { HandledAccessRequest, RequestKeyEntry } from './appAccessActions.js'
import type { BrowserDragItem, FolderAccessMode, PendingShare } from './appTypes.js'
import type { FileContentFailure, FileContentPreloadQueue, FolderStateAnnouncement } from './appControllerTypes.js'
import type { StorageSnapshot } from '../storage/domain.js'
import type { AppSettings } from '../storage/localSettings.js'

interface AppControllerRefsOptions<TNetwork> {
  fileContentCache: Record<string, string>
  fileShareKeys: Record<string, string>
  folderAccessModes: Record<string, FolderAccessMode>
  folderKeys: Record<string, string>
  importKeys: Record<string, string>
  network: TNetwork
  pendingShares: PendingShare[]
  settings: AppSettings
  snapshot: StorageSnapshot
}

export function useAppControllerRefs<TNetwork>(options: AppControllerRefsOptions<TNetwork>) {
  const snapshotRef = useRef(options.snapshot)
  const folderKeysRef = useRef(options.folderKeys)
  const folderAccessModesRef = useRef(options.folderAccessModes)
  const fileShareKeysRef = useRef(options.fileShareKeys)
  const fileContentCacheRef = useRef(options.fileContentCache)
  const fileContentFailuresRef = useRef<Record<string, FileContentFailure>>({})
  const importKeysRef = useRef(options.importKeys)
  const pendingSharesRef = useRef(options.pendingShares)
  const fileContentLoadsRef = useRef<Partial<Record<string, Promise<string>>>>({})
  const fileContentPreloadQueueRef = useRef<FileContentPreloadQueue>({ items: new Map(), activeCount: 0 })
  const fileContentStorageRef = useRef<Record<string, string>>({})
  const folderStateAnnouncementsRef = useRef<Record<string, FolderStateAnnouncement>>({})
  const settingsRef = useRef(options.settings)
  const networkRef = useRef(options.network)
  const autoImportFailuresRef = useRef<Record<string, { retryAfter: number; signature: string }>>({})
  const syncSignaturesRef = useRef<Record<string, string>>({})
  const syncTimersRef = useRef<Record<string, number>>({})
  const syncInFlightRef = useRef<Set<string>>(new Set())
  const autoImportCidsRef = useRef<Set<string>>(new Set())
  const autoImportInFlightRef = useRef<Set<string>>(new Set())
  const helloResponseAtRef = useRef<Record<string, number>>({})
  const accessRequestKeysRef = useRef<Record<string, RequestKeyEntry>>({})
  const handledAccessRequestsRef = useRef<Record<string, HandledAccessRequest>>({})
  // Approvals survive reloads (unlike the in-memory request bookkeeping above), so read them back
  // once on mount -- useState's lazy initializer keeps this off the per-render path.
  const [initialFolderAccessGrants] = useState(loadFolderAccessGrants)
  const folderAccessGrantsRef = useRef(initialFolderAccessGrants)
  const [initialHybridAccessPeers] = useState(createHybridAccessPeers)
  const hybridAccessPeersRef = useRef(initialHybridAccessPeers)
  const dragItemRef = useRef<BrowserDragItem | null>(null)
  const dragItemsRef = useRef<BrowserDragItem[]>([])

  return {
    accessRequestKeysRef, autoImportCidsRef, autoImportFailuresRef, autoImportInFlightRef, dragItemRef, dragItemsRef,
    fileContentCacheRef, fileContentFailuresRef, fileContentLoadsRef, fileContentPreloadQueueRef, fileContentStorageRef, fileShareKeysRef, folderAccessGrantsRef, folderAccessModesRef, folderKeysRef,
    folderStateAnnouncementsRef, handledAccessRequestsRef, hybridAccessPeersRef,
    helloResponseAtRef, importKeysRef, networkRef, pendingSharesRef, settingsRef, snapshotRef,
    syncInFlightRef, syncSignaturesRef, syncTimersRef,
  }
}
