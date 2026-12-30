import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useFolderEscrow } from './useFolderEscrow.js'
import { useWorkspaceSetters, useWorkspaceVault } from './useWorkspaceVault.js'
import { descendantFolderIds, filterByName, sortBrowserFiles, sortBrowserFolders } from './appHelpers.js'
import { createAccessActions } from './appAccessActions.js'
import { createBooksBackupInboxActions, booksBackupTopic } from './appBooksBackupInbox.js'
import { createDragDropActions } from './appDragDropActions.js'
import { createDriveInboxActions, driveInboxTopic } from './appDriveInbox.js'
import { createEnvelopeActions } from './appEnvelopeActions.js'
import { createFileActions } from './appFileActions.js'
import { createFileContentActions } from './appFileContentActions.js'
import { createFileEditActions } from './appFileEditActions.js'
import { createFileHandoffActions } from './appFileHandoffActions.js'
import { createFolderActions } from './appFolderActions.js'
import { createFolderSyncActions } from './appFolderSyncActions.js'
import { createMoveActions } from './appMoveActions.js'
import { createNoteDocInboxActions, noteDocIndexTopic } from './appNoteDocInbox.js'
import { createPanelActions } from './appPanelActions.js'
import { createPapersBackupInboxActions, papersBackupTopic } from './appPapersBackupInbox.js'
import { createPeerActions } from './appPeerActions.js'
import { createSelectionActions } from './appSelectionActions.js'
import { createShareImportActions } from './appShareImportActions.js'
import type { FetchFailure, KeepOffline } from './appTypes.js'
import { fitsVault } from '../vault/onDemand.js'
import { vaultText } from '../vault/i18n.js'
import { deriveFolderFetchState } from './folderFetchState.js'
import { createTownBackupInboxActions, townBackupTopic } from './appTownBackupInbox.js'
import { createTranslationsInboxActions, translationsInboxTopic } from './appTranslationsInbox.js'
import { createVrsns2CatalogOutboxActions } from './appVrsns2CatalogOutbox.js'
import { createVrsns2SpaceInboxActions, vrsns2SpaceInboxTopic } from './appVrsns2SpaceInbox.js'
import { browserSortModeKey, browserViewModeKey, nearestSharedAncestorFolder, requiresLargeDownloadConfirmation } from './appUtils.js'
import { readShared, subscribeShared } from '../storage/sharedBus.js'
import { activeFiles, activeFolders, childFolders, filesInFolder, type FileRecord } from '../storage/domain.js'
import { fetchErrorNotice } from '../util/fetchErrors.js'
import { markOnboardingDone, subscribeOnboardingRequests } from '../storage/onboarding.js'
import { applyThemePreference, saveThemePreference } from '../storage/theme.js'
import { isEd25519DidKey } from '../crypto/didIdentity.js'
import { useMistShare, type ShareEnvelope, type ShareProfile } from '../p2p/p2p.js'
import { roomIdsToMaintain } from '../storage/joinedRooms.js'
import { makeFileShareUrl, makeFolderShareUrl, validFolderShareRoom } from '../share/shareLinks.js'
import { useAppControllerRefs } from './useAppControllerRefs.js'
import { useAppControllerState } from './useAppControllerState.js'
import { useAppEffects } from './useAppEffects.js'
import { useProfileAvatarPicker } from '../hooks/useProfileAvatarPicker.js'
import { useTransferProgress } from '../hooks/useTransferProgress.js'
import { useDeviceSaveQueue } from '../hooks/useDeviceSaveQueue.js'
import { useVaultLinkSettings } from '../vault/link.js'
import { canLoadVaultFile, loadVaultFile, vault } from '../vault/index.js'
import { isKeptOffline, setOfflineItem } from '../vault/offline.js'
import { filePlacement, useOfflineItemsVersion, useVaultFiles, type FilePlacement } from '../vault/placement.js'
import { createTrashActions, withPurgeCleanup } from './appTrashActions.js'
import { listTrash } from '../storage/trash.js'
import { loadMistModule } from '../storage/mistStorage.js'
import { useHandoffIdentity, useQuickHandoff } from './useQuickHandoff.js'

export function useAppController() {
  const {
    settings, setSettings, settingsDraft, setSettingsDraft, snapshot, setSnapshot: writeSnapshot, folderKeys, setFolderKeys: writeFolderKeys, fileShareKeys, setFileShareKeys,
    folderPeers, setFolderPeers, currentFolderId, setCurrentFolderId, query, setQuery, folderNameDraft, setFolderNameDraft, importKeys, setImportKeys,
    browserSortMode, setBrowserSortMode, browserViewMode, setBrowserViewMode, pendingShares, setPendingShares, folderAccessModes, setFolderAccessModes, folderAccessRequests, setFolderAccessRequests,
    joinedRooms, setJoinedRooms, onboardingOpen, setOnboardingOpen,
    fileContentCache, setFileContentCache, settingsOpen, setSettingsOpen, profileOpen, setProfileOpen, themePreference, setThemePreference, folderPanelOpen, setFolderPanelOpen,
    folderPanelMode, setFolderPanelMode, folderPanelFolderId, setFolderPanelFolderId, selectedFileId, setSelectedFileId, detailFileId, setDetailFileId,
    expandedPreviewOpen, setExpandedPreviewOpen, dragActive, setDragActive, dragItem, setDragItem, selectedItems, setSelectedItems,
    dropTargetFolderId, setDropTargetFolderId, reorderTarget, setReorderTarget, notice, setNotice, identityError, setIdentityError, busy, setBusy, deleteRequest, setDeleteRequest,
    downloadConfirmRequest, setDownloadConfirmRequest,
    popoverPositions, setPopoverPositions, shareImportProgress, setShareImportProgress, snapshotLoadedFromStorage,
  } = useAppControllerState()
  const transfer = useTransferProgress()
  const deviceSaves = useDeviceSaveQueue()

  const folders = useMemo(() => activeFolders(snapshot), [snapshot])
  const files = useMemo(() => activeFiles(snapshot), [snapshot])
  const currentFolder = folders.find((folder) => folder.id === currentFolderId) ?? null
  const folderPanelFolder = (folderPanelFolderId ? folders.find((folder) => folder.id === folderPanelFolderId) : currentFolder) ?? null
  const selectedFile = files.find((file) => file.id === selectedFileId) ?? null
  const detailFile = files.find((file) => file.id === detailFileId) ?? null
  const detailFolder = detailFile ? folders.find((folder) => folder.id === detailFile.folderId) ?? null : null
  const escrowCallbacksRef = useRef<{ hasContent(file: typeof files[number]): boolean; loadContent(file: typeof files[number]): Promise<string> }>({ hasContent: () => false, loadContent: () => Promise.reject(new Error('Escrow unavailable')) })
  const fileDataUrls = useMemo(() => Object.fromEntries(files.flatMap((file) => {
    const dataUrl = file.dataUrl ?? fileContentCache[JSON.stringify([file.id, file.checksum, file.size])]
    return dataUrl ? [[file.id, dataUrl]] : []
  })), [fileContentCache, files])
  const selectedPreviewFile = selectedFile ? { ...selectedFile, dataUrl: fileDataUrls[selectedFile.id] } : null
  const detailFileWithContent = detailFile ? { ...detailFile, dataUrl: fileDataUrls[detailFile.id] } : null
  const profileImageFiles = useMemo(() => files.filter((file) => file.mimeType.startsWith('image/')), [files])
  const queryText = query.trim()
  const folderRows = useMemo(() => sortBrowserFolders(filterByName(currentFolderId ? currentFolder ? childFolders(snapshot, currentFolder.id) : [] : childFolders(snapshot, null), queryText), browserSortMode), [browserSortMode, currentFolder, currentFolderId, queryText, snapshot])
  const fileRows = useMemo(() => sortBrowserFiles(filterByName(currentFolder ? filesInFolder(snapshot, currentFolder.id) : [], queryText), browserSortMode), [browserSortMode, currentFolder, queryText, snapshot])
  const pendingFolderShares = useMemo(() => {
    if (currentFolderId !== null) return []
    // Holding the folder key means the owner already approved us; the row is then waiting for the
    // shared data itself (the owner may not have published a cid yet), not for an approval.
    const folderShares = pendingShares
      .filter((share) => share.autoImport && share.type === 'folder-share')
      .map((share) => ({ ...share, accessGranted: Boolean(share.folderId && folderKeys[share.folderId]) }))
    return queryText ? filterByName(folderShares.map((share) => ({ ...share, name: share.folderName ?? 'Shared folder' })), queryText) : folderShares
  }, [currentFolderId, folderKeys, pendingShares, queryText])
  const shareProfile: ShareProfile = useMemo(() => ({ name: settings.profileName }), [settings.profileName])
  const currentFolderKey = currentFolder ? folderKeys[currentFolder.id] ?? '' : ''
  const folderPanelPeers = folderPanelFolder ? folderPeers[folderPanelFolder.id] ?? [] : []
  const folderPanelAccessMode = folderPanelFolder ? folderAccessModes[folderPanelFolder.id] ?? 'approval' : 'approval'
  const folderPanelFolderKey = folderPanelFolder ? folderKeys[folderPanelFolder.id] ?? '' : ''
  const folderPanelAccessRequests = folderPanelFolder ? folderAccessRequests.filter((request) => request.folderId === folderPanelFolder.id) : []
  const detailFolderPeers = detailFolder ? folderPeers[detailFolder.id] ?? [] : []
  const avatarUrl = settings.avatarFileId ? fileDataUrls[settings.avatarFileId] ?? '' : ''
  const draftAvatarUrl = settingsDraft.avatarFileId ? fileDataUrls[settingsDraft.avatarFileId] ?? '' : ''
  const folderShareUrl = folderPanelFolder?.shareEnabled && validFolderShareRoom(folderPanelFolder) &&
    isEd25519DidKey(settings.nodeId) && folderPanelFolderKey
    ? makeFolderShareUrl(folderPanelFolder, settings.roomId, shareProfile, settings.nodeId, folderPanelFolderKey, folderPanelAccessMode) : ''
  const detailFileShareCid = detailFile?.lastShareCid ?? detailFile?.lastCid
  const fileShareUrl = detailFile && detailFileShareCid && detailFolder && fileShareKeys[detailFile.id] ? makeFileShareUrl(detailFile, detailFolder, settings.roomId, snapshot.clock, detailFileShareCid, fileShareKeys[detailFile.id], shareProfile) : ''
  const previewFiles = useMemo(() => (selectedFile ? filesInFolder(snapshot, selectedFile.folderId) : fileRows), [fileRows, selectedFile, snapshot])
  const previewFilesWithContent = useMemo(() => previewFiles.map((file) => ({ ...file, dataUrl: fileDataUrls[file.id] })), [fileDataUrls, previewFiles])
  const selectedFileIndex = selectedFile ? previewFiles.findIndex((file) => file.id === selectedFile.id) : -1
  const selectedPreviewProgress = selectedPreviewFile && !selectedPreviewFile.dataUrl ? transfer.fileLoadProgress[selectedPreviewFile.id] : undefined
  const storageUsed = files.reduce((total, file) => total + file.size, 0)
  const currentFolderStorageUsed = currentFolderId ? files.filter((file) => descendantFolderIds(folders, currentFolderId).has(file.folderId)).reduce((total, file) => total + file.size, 0) : storageUsed

  const envelopeHandlerRef = useRef<(envelope: ShareEnvelope) => void>(() => {})
  const roomIds = useMemo(() => roomIdsToMaintain(settings.roomId, joinedRooms), [settings.roomId, joinedRooms])
  const escrowFlushRef = useRef<() => Promise<void>>(() => Promise.resolve())
  const network = useMistShare(settings, roomIds, useCallback((envelope: ShareEnvelope) => envelopeHandlerRef.current(envelope), []), () => escrowFlushRef.current())
  const {
    accessRequestKeysRef, autoImportCidsRef, autoImportFailuresRef, autoImportInFlightRef, dragItemRef, dragItemsRef,
    fileContentCacheRef, fileContentFailuresRef, fileContentLoadsRef, fileContentPreloadQueueRef, fileContentStorageRef, fileShareKeysRef, folderAccessGrantsRef, folderAccessModesRef, folderKeysRef,
    folderStateAnnouncementsRef, handledAccessRequestsRef, hybridAccessPeersRef,
    helloResponseAtRef, importKeysRef, networkRef, pendingSharesRef, settingsRef, snapshotRef,
    syncInFlightRef, syncSignaturesRef, syncTimersRef,
  } = useAppControllerRefs({ fileContentCache, fileShareKeys, folderAccessModes, folderKeys, importKeys, network, pendingShares, settings, snapshot })
  const { setSnapshot: updateSnapshot, setFolderKeys } = useWorkspaceSetters(snapshotRef, writeSnapshot, folderKeysRef, writeFolderKeys)

  const setSnapshot = useMemo(() => withPurgeCleanup(
    { snapshotRef, setSnapshot: updateSnapshot, folderKeysRef }, fileContentCacheRef, setFileContentCache,
    async cid => (await loadMistModule()).storage_unpin(cid),
  ), [snapshotRef, updateSnapshot, folderKeysRef, fileContentCacheRef, setFileContentCache])

  const peerActions = createPeerActions({ setFolderPeers, settingsRef })
  const fileContent = createFileContentActions({ ...transfer, onDeviceSaveReady: deviceSaves.enqueue, hasEscrowContent: (file) => escrowCallbacksRef.current.hasContent(file), loadEscrowContent: (file) => escrowCallbacksRef.current.loadContent(file), hasVaultContent: canLoadVaultFile, loadVaultContent: loadVaultFile, fileContentCacheRef, fileContentFailuresRef, fileContentLoadsRef, fileContentPreloadQueueRef, fileContentStorageRef, fileShareKeysRef, folderKeysRef, networkRef, setFileContentCache, setNotice, setSnapshot, settingsRef, snapshotRef })
  const escrow = useFolderEscrow({ snapshot, folderKeys, pendingShares, roomIds, nodeId: settings.nodeId, connected: network.state.mode === 'mistlib', setSnapshot, ensureFileContent: fileContent.ensureFileContent })
  useWorkspaceVault({ snapshotRef, folderKeysRef, fileContentCacheRef, setFileContentCache, setSnapshot, setFolderKeys,
    ensureFileContent: fileContent.ensureFileContent, hasPinnedFileContent: fileContent.hasPinnedFileContent, roomIds, nodeId: settings.nodeId })
  escrowCallbacksRef.current = escrow
  escrowFlushRef.current = () => escrow.flush()
  const folderSync = createFolderSyncActions({ ensureFolderFilesStored: fileContent.ensureFolderFilesStored, folderKeysRef, folderStateAnnouncementsRef, hasUntrustedFolderContent: fileContent.hasUntrustedFolderContent, networkRef, setNotice, setSnapshot, settingsRef, snapshotRef, syncInFlightRef, syncSignaturesRef, syncTimersRef })
  const access = createAccessActions({
    accessRequestKeysRef,
    folderAccessGrantsRef,
    folderAccessModesRef,
    folderKeysRef,
    handledAccessRequestsRef,
    hybridAccessPeersRef,
    networkRef,
    openFolderAccessRequests: (folderId) => {
      setFolderPanelFolderId(folderId)
      setFolderPanelMode('access')
      setFolderPanelOpen(true)
      setSettingsOpen(false)
      setProfileOpen(false)
      setDetailFileId(null)
    },
    setFolderAccessRequests,
    setFolderKeys,
    setImportKeys,
    setNotice,
    setPendingShares,
    settingsRef,
    snapshotRef,
  })
  const shareImport = createShareImportActions({ accessRequestKeysRef, autoImportCidsRef, autoImportFailuresRef, autoImportInFlightRef, clearFolderSyncTimer: folderSync.clearFolderSyncTimer, importKeys, materializeFolderBundleFiles: fileContent.materializeFolderBundleFiles, networkRef, pendingSharesRef, rememberFolderPeer: peerActions.rememberFolderPeer, setBusy, setCurrentFolderId, setDetailFileId, setFileContentCache, setFileShareKeys, setFolderKeys, setImportKeys, setNotice, setPendingShares, setShareImportProgress, setSnapshot, settingsRef, snapshotRef, syncSignaturesRef })
  const panel = createPanelActions({ previewFiles, profileImageFiles, selectedFileId, setCurrentFolderId, setDetailFileId, setExpandedPreviewOpen, setFolderNameDraft, setFolderPanelFolderId, setFolderPanelMode, setFolderPanelOpen, setImportKeys, setJoinedRooms, setNotice, setPendingShares, setPopoverPositions, setProfileOpen, setSelectedFileId, setSettings, setSettingsOpen, settings, settingsDraft })
  useVaultLinkSettings(panel.openSettings)
  const envelope = createEnvelopeActions({ announceSharedFolders: folderSync.announceSharedFolders, autoImportCidsRef, autoImportFolderShare: shareImport.autoImportFolderShare, autoImportInFlightRef, autoImportLinkedShare: shareImport.autoImportLinkedShare, currentFolderId, detailFileId, folderKeysRef, folderPanelFolderId, handleFileContentRepairRequest: fileContent.handleFileContentRepairRequest, handleFolderAccessDenied: access.handleFolderAccessDenied, handleFolderAccessGrant: access.handleFolderAccessGrant, handleFolderAccessRequest: access.handleFolderAccessRequest, helloResponseAtRef, importKeysRef, pendingSharesRef, rememberFolderPeer: peerActions.rememberFolderPeer, scheduleFolderSync: folderSync.scheduleFolderSync, selectedFileId, setCurrentFolderId, setDetailFileId, setExpandedPreviewOpen, setFolderKeys, setFolderPanelFolderId, setFolderPanelOpen, setNotice, setPendingShares, setSelectedFileId, setSnapshot, snapshotRef })
  envelopeHandlerRef.current = envelope.handleEnvelope
  const folderActions = createFolderActions({ announceFolderChange: folderSync.announceFolderChange, clearFolderSyncTimer: folderSync.clearFolderSyncTimer, currentFolder, currentFolderId, currentFolderKey, ensureFolderFilesStored: fileContent.ensureFolderFilesStored, folderAccessModes, folderKeysRef, folderPanelFolder, folderPanelFolderId, folders, networkRef, scheduleFolderSync: folderSync.scheduleFolderSync, setBusy, setCurrentFolderId, setDeleteRequest, setDetailFileId, setExpandedPreviewOpen, setFolderKeys, setFolderNameDraft, setFolderPanelFolderId, setFolderPanelOpen, setNotice, setProfileOpen, setSelectedFileId, setSettings, setSettingsOpen, setSnapshot, settings, shareProfile, snapshot, snapshotRef, syncSignaturesRef })
  const moveActions = createMoveActions({ announceFolderChange: folderSync.announceFolderChange, ensureFileContent: fileContent.ensureFileContent, folderKeysRef, scheduleFolderSync: folderSync.scheduleFolderSync, setBusy, setFileContentCache, setFolderKeys, setNotice, setSnapshot, settings, snapshotRef })
  const fileHandoffActions = createFileHandoffActions({ ensureFileContent: fileContent.ensureFileContent, setNotice, settingsRef })
  const fileEditActions = createFileEditActions({ announceFolderChange: folderSync.announceFolderChange, folderKeysRef, scheduleFolderSync: folderSync.scheduleFolderSync, setFileContentCache, setFolderKeys, setNotice, setSnapshot, settingsRef, snapshotRef })
  const fileActions = createFileActions({ announceFolderChange: folderSync.announceFolderChange, currentFolderId, deleteFolder: folderActions.deleteFolder, deleteRequest, ensureFileContent: fileContent.ensureFileContent, fileShareKeys, folderKeysRef, folders, networkRef, scheduleFolderSync: folderSync.scheduleFolderSync, setBusy, setCurrentFolderId, setDeleteRequest, setDetailFileId, setFileContentCache, setFileShareKeys, setFolderKeys, setFolderPanelOpen, setNotice, setProfileOpen, setSelectedItems, setSettingsOpen, setSnapshot, settings, shareProfile, snapshot, snapshotRef })
  const trashActions = createTrashActions({ announceFolderChange: folderSync.announceFolderChange, folderKeysRef, nodeId: settings.nodeId, scheduleFolderSync: folderSync.scheduleFolderSync, setNotice, setSnapshot, snapshotRef })
  const [trashOpen, setTrashOpen] = useState(false)
  const trashItems = useMemo(() => trashOpen ? listTrash(snapshot) : [], [snapshot, trashOpen])

  const vaultFiles = useVaultFiles(vault)
  useOfflineItemsVersion()
  const filePlacements = useMemo(() => {
    const placements: Record<string, FilePlacement | undefined> = {}
    if (!vaultFiles.active) return placements
    for (const file of fileRows) {
      const local = fileContent.canResolveFileContent(file)
      placements[file.id] = filePlacement(file, { ...vaultFiles, local, shared: Boolean(nearestSharedAncestorFolder(snapshot, file.folderId)) })
    }
    return placements
  }, [fileContentCache, fileRows, folderKeys, snapshot, vaultFiles])

  /** Undefined while there is no vault to download from. */
  function keepOfflineState(item: { id: string; parentId: string | null; size?: number }): KeepOffline | undefined {
    if (!vaultFiles.active || item.size !== undefined && !fitsVault({ size: item.size })) return undefined
    const inherited = isKeptOffline({ id: '', folderId: item.parentId ?? '' }, snapshot.folders)
    return { on: inherited || isKeptOffline({ id: item.id, folderId: '' }, snapshot.folders), inherited }
  }

  function setKeepOffline(id: string, on: boolean): void {
    if (!setOfflineItem(id, on)) return setNotice({ tone: 'error', text: vaultText().persistWorkspace })
    if (on) void vault.restoreNow()
  }

  // Auto-import translations that tc-translate publishes on the shared bus,
  // materializing each as a Markdown file (reuses fileActions.uploadFiles).
  const uploadFilesRef = useRef(fileActions.uploadFiles)
  uploadFilesRef.current = fileActions.uploadFiles
  const translationsInbox = useMemo(() => createTranslationsInboxActions({ snapshotRef, setSnapshot, settingsRef, uploadFilesRef, setNotice }), [])
  useEffect(() => {
    const existing = readShared(translationsInboxTopic)
    if (existing) translationsInbox.importFromInbox(existing)
    return subscribeShared(translationsInboxTopic, (record) => translationsInbox.importFromInbox(record))
  }, [])
  // Auto-import files that tc-note publishes on the shared bus after a file
  // drop in its editor (reuses fileActions.uploadFiles, same as above).
  const driveInbox = useMemo(() => createDriveInboxActions({ snapshotRef, setSnapshot, settingsRef, uploadFilesRef }), [])
  useEffect(() => {
    const existing = readShared(driveInboxTopic)
    if (existing) driveInbox.importFromInbox(existing)
    return subscribeShared(driveInboxTopic, (record) => driveInbox.importFromInbox(record))
  }, [])
  // Auto-import notes that tc-note publishes on its note-doc-index, one
  // Markdown file per note (kept in sync in place as notes are edited).
  const noteDocInbox = useMemo(() => createNoteDocInboxActions({ snapshotRef, setSnapshot, settingsRef, folderKeysRef, setFolderKeys, setFileContentCache }), [])
  useEffect(() => {
    const existing = readShared(noteDocIndexTopic)
    if (existing) noteDocInbox.importFromIndex(existing)
    return subscribeShared(noteDocIndexTopic, (record) => noteDocInbox.importFromIndex(record))
  }, [])
  // Auto-import tc-town's full data bundle backup, kept as a single
  // auto-updating file in a dedicated "TC Town" folder.
  const townBackupInbox = useMemo(() => createTownBackupInboxActions({ snapshotRef, setSnapshot, settingsRef, folderKeysRef, setFolderKeys, setFileContentCache }), [])
  useEffect(() => {
    const existing = readShared(townBackupTopic)
    if (existing) townBackupInbox.importFromBackup(existing)
    return subscribeShared(townBackupTopic, (record) => townBackupInbox.importFromBackup(record))
  }, [])
  // Auto-import tc-books's full data bundle backup, kept as a single
  // auto-updating file in a dedicated "TC Books" folder.
  const booksBackupInbox = useMemo(() => createBooksBackupInboxActions({ snapshotRef, setSnapshot, settingsRef, folderKeysRef, setFolderKeys, setFileContentCache }), [])
  useEffect(() => {
    const existing = readShared(booksBackupTopic)
    if (existing) booksBackupInbox.importFromBackup(existing)
    return subscribeShared(booksBackupTopic, (record) => booksBackupInbox.importFromBackup(record))
  }, [])
  // Auto-import tc-papers's full review-data backup, kept as a single
  // auto-updating file in a dedicated "TC Papers" folder.
  const papersBackupInbox = useMemo(() => createPapersBackupInboxActions({ snapshotRef, setSnapshot, settingsRef, folderKeysRef, setFolderKeys, setFileContentCache }), [])
  useEffect(() => {
    const existing = readShared(papersBackupTopic)
    if (existing) papersBackupInbox.importFromBackup(existing)
    return subscribeShared(papersBackupTopic, (record) => papersBackupInbox.importFromBackup(record))
  }, [])
  // Auto-import tc-vrsns2's (TC Space) catalog snapshot, one file per
  // avatar/world/object, into a dedicated "TC Space" folder.
  const vrsns2SpaceInbox = useMemo(() => createVrsns2SpaceInboxActions({ snapshotRef, setSnapshot, settingsRef, folderKeysRef, setFolderKeys, setFileContentCache }), [])
  useEffect(() => {
    const existing = readShared(vrsns2SpaceInboxTopic)
    if (existing) vrsns2SpaceInbox.importFromSpaceInbox(existing)
    return subscribeShared(vrsns2SpaceInboxTopic, (record) => vrsns2SpaceInbox.importFromSpaceInbox(record))
  }, [])
  // Publish this workspace's "TC Space" folder to tc-vrsns2's catalog inbox
  // (reverse direction of vrsns2SpaceInbox above) whenever the snapshot
  // changes, debounced like useDriveIndexPublishEffect's shared-bus publish
  // so a burst of edits collapses into one publish instead of one per change.
  const vrsns2CatalogOutbox = useMemo(() => createVrsns2CatalogOutboxActions({ snapshotRef, settingsRef, fileContentCacheRef }), [])
  useEffect(() => {
    const timer = window.setTimeout(() => void vrsns2CatalogOutbox.publishCatalogOutbox(), 1000)
    return () => window.clearTimeout(timer)
  }, [snapshot])
  useEffect(() => subscribeOnboardingRequests(() => setOnboardingOpen(true)), [])
  const quickHandoff = useQuickHandoff({ identity: useHandoffIdentity(settings.nodeId), name: settings.profileName, readSource: fileContent.readHandoffSource })
  const selection = createSelectionActions({ fileRows, files, folderRows, folders, moveActions, selectedItems, setDeleteRequest, setNotice, setSelectedItems, onHandoff: quickHandoff.sendStored })
  const dragDrop = createDragDropActions({ announceFolderChange: folderSync.announceFolderChange, browserViewMode, currentFolderId, dragItemRef, dragItemsRef, moveActions, scheduleFolderSync: folderSync.scheduleFolderSync, selectedItems, setDragActive, setDragItem, setDropTargetFolderId, setNotice, setReorderTarget, setSelectedItems, setSnapshot, settings, snapshotRef, uploadFiles: fileActions.uploadFiles })
  const avatarPicker = useProfileAvatarPicker({ canResolveFileContent: fileContent.canResolveFileContent, ensureFileContent: fileContent.ensureFileContent, fileContentCacheRef, fileDataUrls, preloadFileContent: fileContent.preloadFileContent, profileImageFiles, selectedAvatarFileId: settingsDraft.avatarFileId, setNotice, setSettingsDraft })

  useAppEffects({
    acceptLinkedShare: panel.acceptLinkedShare,
    announceSharedFolders: folderSync.announceSharedFolders,
    autoImportCidsRef,
    autoImportFolderShare: shareImport.autoImportFolderShare,
    autoImportInFlightRef,
    autoImportLinkedShare: shareImport.autoImportLinkedShare,
    browserViewMode,
    browserViewModeKey,
    browserSortMode,
    browserSortModeKey,
    canOpenFileContent: fileContent.canOpenFileContent,
    canResolveFileContent: fileContent.canResolveFileContent,
    clearFolderSyncTimer: folderSync.clearFolderSyncTimer,
    currentFolder,
    currentFolderId,
    detailFileId,
    ensureFileContent: fileContent.ensureFileContent,
    expandedPreviewOpen,
    fileContentCache,
    fileContentCacheRef,
    fileContentFailuresRef,
    fileDataUrls,
    fileShareKeys,
    fileShareKeysRef,
    files,
    folderAccessModes,
    folderAccessModesRef,
    folderKeys,
    folderKeysRef,
    folderPeers,
    folders,
    handlePreviewKey: panel.handlePreviewKey,
    importKeys,
    importKeysRef,
    isPendingShareAlreadyImported: shareImport.isPendingShareAlreadyImported,
    joinedRooms,
    markPendingShareImported: shareImport.markPendingShareImported,
    network,
    networkMode: network.state.mode,
    networkRef,
    stablePeerCount: network.state.stablePeers.length,
    stablePeerKey: network.state.stablePeers.toSorted().join(','),
    pendingShares,
    pendingSharesRef,
    preloadFileContent: fileContent.preloadFileContent,
    preloadFolderContents: fileContent.preloadFolderContents,
    previewFiles,
    profileOpen,
    scheduleFolderSync: folderSync.scheduleFolderSync,
    requestFolderAccess: access.requestFolderAccess,
    selectedFile,
    selectedFileId,
    selectedPreviewFile,
    selectFolder: panel.selectFolder,
    setCurrentFolderId,
    setDetailFileId,
    setExpandedPreviewOpen,
    setFolderKeys,
    setFolderNameDraft,
    setIdentityError,
    setNotice,
    setSelectedFileId,
    setSettings,
    setSettingsDraft,
    setSnapshot,
    settings,
    settingsOpen,
    settingsRef,
    snapshot,
    snapshotLoadedFromStorage,
    snapshotRef,
    syncSignaturesRef,
    syncTimersRef,
  })

  useEffect(() => setSelectedItems([]), [currentFolderId])

  // Notices are replaced or cleared on navigation; keep the latest fetch failure for diagnostics.
  const [lastFetchFailure, setLastFetchFailure] = useState<FetchFailure | null>(null)
  useEffect(() => {
    if (notice.detail) setLastFetchFailure({ at: new Date().toLocaleTimeString(), detail: notice.detail })
  }, [notice])

  // An empty folder whose shared data has not arrived (offline, 0 peers, fetch failed) must not
  // look like a genuinely empty folder.
  const folderFetchState = deriveFolderFetchState({ folderId: currentFolder?.id ?? null, hasVisibleItems: folderRows.length + fileRows.length > 0, pendingShares, shareImportProgress, peerCount: network.state.peers.length })

  async function retryFileContent(file: FileRecord): Promise<void> {
    const current = snapshotRef.current.files.find((item) => item.id === file.id && !item.deletedAt)
    if (!current) return
    try {
      await fileContent.ensureFileContent(current, { trackProgress: true })
    } catch (error) {
      // An imported note may still have its body in tc-note's own block.
      const notes = readShared(noteDocIndexTopic)
      if (notes && await noteDocInbox.restoreFromIndex(notes, current.id)) return
      setNotice(fetchErrorNotice(error, 'ファイル本文', 'ファイル本文を取得できませんでした'))
    }
  }

  function retryFolderFetch(): void {
    const folderId = currentFolder?.id
    if (!folderId) return
    let started = 0
    for (const share of pendingShares) {
      const cid = share.cid
      if (share.type !== 'folder-share' || share.folderId !== folderId || !cid) continue
      if (autoImportInFlightRef.current.has(cid)) { started++; continue }
      const linkedKey = importKeys[cid]?.trim()
      const folderKey = folderKeys[folderId]
      if (share.autoImport && linkedKey) void shareImport.autoImportLinkedShare(share, linkedKey, { force: true })
      else if (folderKey) void shareImport.autoImportFolderShare(share, folderKey, { force: true })
      else continue
      started++
    }
    if (!started) setNotice({ tone: 'info', text: '共有元からの共有データを待っています。共有元がオンラインになると自動的に取得します' })
  }

  function requestDownloadFile(file: typeof files[number]): void {
    if (requiresLargeDownloadConfirmation(file.size)) {
      setDownloadConfirmRequest({ type: 'file', file, size: file.size })
      return
    }
    void fileContent.downloadStoredFile(file)
  }

  function requestDownloadFolder(folder: typeof folders[number]): void {
    const folderSize = folderDownloadSize(snapshot, folder.id)
    if (requiresLargeDownloadConfirmation(folderSize)) {
      setDownloadConfirmRequest({ type: 'folder', folder, size: folderSize })
      return
    }
    void fileContent.downloadFolderAsZip(folder)
  }

  function confirmDownload(): void {
    const request = downloadConfirmRequest
    if (!request) return
    setDownloadConfirmRequest(null)
    if (request.type === 'file') void fileContent.downloadStoredFile(request.file)
    else void fileContent.downloadFolderAsZip(request.folder)
  }

  function closeOnboarding(): void {
    markOnboardingDone()
    setOnboardingOpen(false)
  }

  function saveOnboardingProfileName(name: string): void {
    const trimmed = name.trim()
    if (!trimmed) return
    setSettings((current) => ({ ...current, profileName: trimmed }))
    setSettingsDraft((current) => ({ ...current, profileName: trimmed }))
  }

  function toggleTheme(): void {
    const next = themePreference === 'dark' ? 'light' : 'dark'
    saveThemePreference(next)
    applyThemePreference(next)
    setThemePreference(next)
  }

  return {
    quickHandoff,
    deviceSaves,
    avatarUrl,
    beginCreateFolder: folderActions.beginCreateFolder,
    beginItemDrag: dragDrop.beginItemDrag,
    browserSortMode,
    browserViewMode,
    busy,
    cancelCreateFolder: folderActions.cancelCreateFolder,
    cancelPendingShare: shareImport.cancelPendingShare,
    closeOnboarding,
    confirmCreateFolder: () => folderActions.confirmCreateFolder(folderNameDraft),
    confirmDelete: fileActions.confirmDelete,
    copyText: panel.copyText,
    currentFolder,
    currentFolderId,
    currentFolderStorageUsed,
    deleteCurrentFolder: folderActions.deleteCurrentFolder,
    deleteRequest,
    detailFileWithContent,
    detailFolderPeers,
    downloadConfirmRequest,
    downloadProgress: transfer.downloadProgress,
    confirmDownload,
    requestDownloadFile,
    requestDownloadFolder,
    draftAvatarUrl,
    dragActive,
    dragItem,
    dropTargetFolderId,
    endItemDrag: dragDrop.endItemDrag,
    expandedPreviewOpen,
    canOpenFileContent: fileContent.canOpenFileContent,
    retryFileContent,
    fileLoadFailures: transfer.fileLoadFailures,
    fileLoadProgress: transfer.fileLoadProgress,
    fileDataUrls,
    filePlacements,
    fileRows,
    fileShareKeys,
    fileShareUrl,
    files,
    folderNameDraft,
    folderPanelFolder,
    folderPanelMode,
    folderPanelOpen,
    folderPanelAccessMode,
    folderPanelAccessRequests,
    folderPanelPeers,
    folderEscrowView: folderPanelFolder ? escrow.views[folderPanelFolder.id] : undefined,
    configureFolderEscrow: escrow.configure,
    escrowAppRoomIds: escrow.appRoomIds,
    folderRows,
    folderShareUrl,
    handleBrowserItemDragLeave: dragDrop.handleBrowserItemDragLeave,
    handleBrowserItemDragOver: dragDrop.handleBrowserItemDragOver,
    handleBrowserItemDrop: dragDrop.handleBrowserItemDrop,
    handleDrag: dragDrop.handleDrag,
    handleDrop: dragDrop.handleDrop,
    handleMoveTargetDragLeave: dragDrop.handleMoveTargetDragLeave,
    handleMoveTargetDragOver: dragDrop.handleMoveTargetDragOver,
    handleMoveTargetDrop: dragDrop.handleMoveTargetDrop,
    identityError,
    importKeys,
    importShare: shareImport.importShare,
    joinedRooms,
    leaveJoinedRoom: (roomId: string) => { void escrow.flush(roomId).finally(() => panel.leaveJoinedRoom(roomId)) },
    movePopover: panel.movePopover,
    movePreview: panel.movePreview,
    networkState: network.state,
    notice,
    onboardingOpen,
    openFile: panel.openFile,
    openFolderPanel: panel.openFolderPanel,
    openFolderSharePanel: panel.openFolderSharePanel,
    openProfile: panel.openProfile,
    openProfileAvatarImages: avatarPicker.openProfileAvatarImages,
    openSettings: panel.openSettings,
    lastFetchFailure,
    folderFetchState,
    retryFolderFetch,
    patchCurrentFolder: folderActions.patchCurrentFolder,
    pendingFolderShares,
    pendingShares,
    popoverPositions,
    preloadFileContent: fileContent.preloadFileContent,
    previewFiles,
    previewFilesWithContent,
    profileAvatarImages: avatarPicker.profileAvatarImages,
    profileOpen,
    query,
    renameFile: fileActions.renameFile,
    reorderTarget,
    requestDeleteFile: fileActions.requestDeleteFile,
    requestDeleteFolder: folderActions.requestDeleteFolder,
    saveFolderToMist: folderActions.saveFolderToMist,
    saveOnboardingProfileName,
    saveProfileDraft: panel.saveProfileDraft,
    saveTextFileContent: fileEditActions.saveTextFileContent,
    sendFileToApp: fileHandoffActions.sendFileToApp,
    saveSettingsDraft: panel.saveSettingsDraft,
    selectFolder: panel.selectFolder,
    selectProfileAvatarImage: avatarPicker.selectProfileAvatarImage,
    selectedFileIndex,
    selectedPreviewFile,
    selectedPreviewProgress,
    selection,
    setBrowserSortMode, setBrowserViewMode, setDeleteRequest, setDetailFileId, setDownloadConfirmRequest, setExpandedPreviewOpen, setFolderNameDraft,
    setFolderAccessModes, setFolderPanelOpen, setImportKeys, setProfileOpen, setQuery, setSettingsDraft, setSettingsOpen,
    settings,
    settingsDraft,
    settingsOpen,
    shareFile: fileActions.shareFile,
    shareFolder: folderActions.shareFolder,
    shareImportProgress,
    approveFolderAccess: access.approveFolderAccess,
    rejectFolderAccess: access.rejectFolderAccess,
    showFileDetails: panel.showFileDetails,
    showFolderDetails: panel.showFolderDetails,
    showFolderShare: panel.showFolderShare,
    snapshot,
    storageUsed,
    themePreference,
    toggleTheme,
    keepOfflineState,
    setKeepOffline,
    trashOpen,
    setTrashOpen,
    trashItems,
    purgeTrashItems: trashActions.purgeTrashItems,
    restoreTrashItem: trashActions.restoreTrashItem,
    uploadFiles: fileActions.uploadFiles,
  }
}

export type AppController = ReturnType<typeof useAppController>

function folderDownloadSize(snapshot: import('../storage/domain.js').StorageSnapshot, folderId: string): number {
  const folderIds = descendantFolderIds(activeFolders(snapshot), folderId)
  return activeFiles(snapshot).filter((file) => folderIds.has(file.folderId)).reduce((total, file) => total + file.size, 0)
}
