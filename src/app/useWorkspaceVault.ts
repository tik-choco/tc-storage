import { useCallback, useEffect, useLayoutEffect, useRef } from 'preact/hooks'
import { stableStringify } from '@tik-choco/mistvault'
import { escrowAppRooms } from '../escrow/appRooms.js'
import { fileContentIdentity, stripSnapshotFileContent, type FileRecord, type StorageSnapshot } from '../storage/domain.js'
import { bytesToDataUrl } from '../storage/fileIO.js'
import { persistSnapshot } from '../storage/localSnapshot.js'
import { loadMistModule, saveEncryptedFileToMist } from '../storage/mistStorage.js'
import { dataUrlToBytes } from '../util/zip.js'
import { notifyVaultRooms, notifyWorkspace, registerVaultHost, type VaultHost } from '../vault/host.js'
import { fileBeforeVaultMove, hasCachedFileBytes, rememberRestoredFile, restoredFileCid } from '../vault/localContent.js'
import { addVaultKeys, mergeFolderKeys, readSeenFolderKeys, rememberVaultKeys } from '../vault/folderKeys.js'
import { applyWorkspace } from '../vault/adapter.js'
import { projectFolderKeys, projectWorkspace } from '../vault/state.js'
import { vaultText } from '../vault/i18n.js'
import type { MutableRef, SetState } from './appControllerTypes.js'

type Keys = Record<string, string>

// Preact's functional setters run synchronously, including updates in the same render batch.
export function useWorkspaceSetters(
  snapshotRef: MutableRef<StorageSnapshot>, writeSnapshot: SetState<StorageSnapshot>,
  keysRef: MutableRef<Keys>, writeKeys: SetState<Keys>,
) {
  const setSnapshot: typeof writeSnapshot = useCallback(update => writeSnapshot(previous => {
    const next = typeof update === 'function' ? update(previous) : update
    snapshotRef.current = next
    if (next.folders !== previous.folders) notifyVaultRooms()
    if ((next.folders !== previous.folders || next.files !== previous.files ||
        next.scopeTombstones !== previous.scopeTombstones || next.originNode !== previous.originNode) &&
        stableStringify(projectWorkspace(previous, {})) !== stableStringify(projectWorkspace(next, {}))) notifyWorkspace()
    return next
  }), [writeSnapshot])
  const setFolderKeys: typeof writeKeys = useCallback(update => writeKeys(previous => {
    const next = typeof update === 'function' ? update(previous) : update
    keysRef.current = next
    if (next !== previous) {
      let seen: Keys = {}
      // Ordinary edits still work if the browser denies vault storage access.
      try { seen = readSeenFolderKeys() } catch { /* Compare the active keys. */ }
      const projected = (keys: Keys) => projectFolderKeys(snapshotRef.current.folders, mergeFolderKeys(keys, seen))
      if (stableStringify(projected(previous)) !== stableStringify(projected(next))) notifyWorkspace()
    }
    return next
  }), [writeKeys])
  return { setSnapshot, setFolderKeys }
}

interface Options {
  snapshotRef: MutableRef<StorageSnapshot>
  folderKeysRef: MutableRef<Keys>
  fileContentCacheRef: MutableRef<Record<string, string>>
  setFileContentCache: SetState<Record<string, string>>
  setSnapshot: SetState<StorageSnapshot>
  setFolderKeys: SetState<Keys>
  ensureFileContent(file: FileRecord, options?: { fromVault?: boolean }): Promise<FileRecord>
  hasPinnedFileContent(file: FileRecord): Promise<boolean>
  roomIds: string[]
  nodeId: string
}

export function useWorkspaceVault(options: Options) {
  const latest = useRef(options)
  latest.current = options
  useLayoutEffect(notifyVaultRooms, [options.roomIds])
  useEffect(() => registerVaultHost(createWorkspaceVaultHost(latest)), [])
}

export function createWorkspaceVaultHost(latest: MutableRef<Options>): VaultHost {
  const { snapshotRef, folderKeysRef, fileContentCacheRef, setFileContentCache, setSnapshot, setFolderKeys } = latest.current
  return {
    getSnapshot: () => snapshotRef.current,
    snapshot: () => projectWorkspace(snapshotRef.current, mergeFolderKeys(folderKeysRef.current, readSeenFolderKeys())),
    appRooms: () => escrowAppRooms(latest.current.roomIds, snapshotRef.current.folders),
    applyWorkspace(incoming) {
      const next = applyWorkspace(snapshotRef.current, incoming)
      const keys = addVaultKeys(folderKeysRef.current, next.folders, incoming.folderKeys)
      rememberVaultKeys(incoming.folderKeys)
      // Never let the normal quota fallback replace the previous durable workspace with a lossy copy.
      const expected = JSON.stringify(stripSnapshotFileContent(next))
      const saved = persistSnapshot(next, {
        getItem: key => localStorage.getItem(key),
        setItem(key, value) {
          if (value !== expected) throw new Error(vaultText().persistWorkspace)
          localStorage.setItem(key, value)
        },
      })
      if (!saved) throw new Error(vaultText().persistWorkspace)
      if (keys !== folderKeysRef.current) setFolderKeys(keys)
      setSnapshot(next)
    },
    async readFileBytes(file) {
      // Bytes offered to the vault must come from this device, not from the vault itself.
      const loaded = await latest.current.ensureFileContent(file, { fromVault: false })
      if (!loaded.dataUrl) throw new Error(vaultText().missing)
      return dataUrlToBytes(loaded.dataUrl)
    },
    async hasFileBytes(file) {
      if (await hasCachedFileBytes(file, fileContentCacheRef.current)) return true
      for (const location of [file, fileBeforeVaultMove(file)]) {
        if (!location) continue
        const cid = restoredFileCid(location, folderKeysRef.current[location.folderId])
        try {
          if (cid && await (await loadMistModule()).storage_is_pinned(cid)) return true
          if (await latest.current.hasPinnedFileContent(location)) return true
        } catch { /* Try the other local pin. */ }
      }
      return false
    },
    mayHaveFileBytes: file => Boolean(file.dataUrl || file.lastCid || fileContentCacheRef.current[fileContentIdentity(file)] ||
      fileContentCacheRef.current[file.id] || restoredFileCid(file, folderKeysRef.current[file.folderId])),
    async installFileBytes(file, bytes) {
      const passphrase = folderKeysRef.current[file.folderId]
      const folder = snapshotRef.current.folders.find(f => f.id === file.folderId)
      // mistvault keeps rejected writes pending and retries them after subsequent restores.
      if (!folder || !passphrase) throw new Error(vaultText().missingKey)
      const dataUrl = bytesToDataUrl(bytes, file.mimeType)
      const cid = restoredFileCid(file, passphrase)
      const mist = await loadMistModule()
      if (!cid || !await mist.storage_is_pinned(cid)) {
        const saved = await saveEncryptedFileToMist({ folder, file: { ...file, dataUrl }, passphrase, originNode: latest.current.nodeId })
        const existing = restoredFileCid(file, passphrase)
        if (existing && existing !== cid) {
          // Another install recorded a pin for this checksum/key while encryption was in flight.
          if (existing !== saved) await mist.storage_unpin(saved)
        } else {
          try {
            if (folderKeysRef.current[file.folderId] !== passphrase || !snapshotRef.current.files.some(f =>
              !f.deletedAt && f.folderId === file.folderId && f.checksum === file.checksum)) throw new Error(vaultText().missing)
            rememberRestoredFile(file, passphrase, saved)
          } catch (error) {
            await mist.storage_unpin(saved)
            throw error
          }
        }
      }
      setFileContentCache(cache => {
        fileContentCacheRef.current = { ...cache, [fileContentIdentity(file)]: dataUrl }
        return fileContentCacheRef.current
      })
    },
  }
}
