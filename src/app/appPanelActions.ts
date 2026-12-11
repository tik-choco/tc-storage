import { pendingShareKey, type FolderPanelMode, type Notice, type PendingShare } from './appTypes.js'
import { clearStaleErrorNotice } from './folderFetchState.js'
import type { SetState } from './appControllerTypes.js'
import { copyToClipboard } from '../util/clipboard.js'
import type { FileRecord, FolderRecord } from '../storage/domain.js'
import { defaultRoomId, type AppSettings } from '../storage/localSettings.js'
import { isHandoffRoom } from '../handoff/handoffLink.js'
import { removeJoinedRoom, upsertJoinedRoom, type JoinedRoom } from '../storage/joinedRooms.js'
import { loadImportKeys, loadPendingShares, saveImportKeys, savePendingShares } from '../share/pendingShares.js'
import type { LinkedShare } from '../share/shareLinks.js'
import type { PopoverKind, PopoverPosition } from '../components/FloatingPopover.js'
import { popoverPositionFromAnchor } from '../components/FloatingPopover.js'

interface PanelOptions {
  previewFiles: FileRecord[]
  profileImageFiles: FileRecord[]
  selectedFileId: string | null
  setCurrentFolderId: SetState<string | null>
  setDetailFileId: SetState<string | null>
  setExpandedPreviewOpen: SetState<boolean>
  setFolderNameDraft: SetState<string | null>
  setFolderPanelFolderId: SetState<string | null>
  setFolderPanelMode: SetState<FolderPanelMode>
  setFolderPanelOpen: SetState<boolean>
  setImportKeys: SetState<Record<string, string>>
  setJoinedRooms: SetState<JoinedRoom[]>
  setNotice: SetState<Notice>
  setPendingShares: SetState<PendingShare[]>
  setPopoverPositions: SetState<Record<PopoverKind, PopoverPosition>>
  setProfileOpen: SetState<boolean>
  setSelectedFileId: SetState<string | null>
  setSettings: SetState<AppSettings>
  setSettingsOpen: SetState<boolean>
  settings: AppSettings
  settingsDraft: AppSettings
}

export function createPanelActions(options: PanelOptions) {
  const {
    previewFiles, profileImageFiles, selectedFileId, setCurrentFolderId, setDetailFileId,
    setExpandedPreviewOpen, setFolderNameDraft, setFolderPanelFolderId, setFolderPanelMode, setFolderPanelOpen, setImportKeys,
    setJoinedRooms, setNotice, setPendingShares, setPopoverPositions, setProfileOpen, setSelectedFileId,
    setSettings, setSettingsOpen, settings, settingsDraft,
  } = options

  function saveSettingsDraft() {
    if (isHandoffRoom(settingsDraft.roomId.trim())) {
      setNotice({ tone: 'error', text: 'tch- is reserved for one-time QR handoff rooms' })
      return
    }
    setSettings(normalizedSettingsDraft())
    setSettingsOpen(false)
    setNotice({ tone: 'success', text: '共有設定を保存しました' })
  }

  function saveProfileDraft() {
    setSettings(normalizedSettingsDraft())
    setProfileOpen(false)
    setNotice({ tone: 'success', text: 'プロフィールを保存しました' })
  }

  function normalizedSettingsDraft(): AppSettings {
    const avatarFileId = settingsDraft.avatarFileId && profileImageFiles.some((file) => file.id === settingsDraft.avatarFileId) ? settingsDraft.avatarFileId : ''
    return {
      ...settingsDraft,
      roomId: isHandoffRoom(settingsDraft.roomId.trim()) ? settings.roomId : settingsDraft.roomId.trim() || defaultRoomId(),
      nodeId: settings.nodeId,
      identity: settings.identity,
      profileName: settingsDraft.profileName.trim() || 'Local user',
      avatarUrl: '',
      avatarFileId,
    }
  }

  function copyText(value: string, label: string) {
    void copyToClipboard(value).then((ok) => setNotice({ tone: ok ? 'success' : 'error', text: ok ? `${label} をコピーしました` : `${label} をコピーできませんでした` }))
  }

  function acceptLinkedShare({ share, key }: LinkedShare): boolean {
    if (isHandoffRoom(share.roomId)) return false
    const linkedShare = { ...share, autoImport: true }
    const keyValue = pendingShareKey(share)
    // Persist synchronously, before any state update: useShareLinkImport strips the #tc-share
    // hash from the URL as soon as this returns, and the state-driven persistence effect only
    // runs on the next render -- without this the hash (the only copy of the share) is gone
    // while nothing has been saved yet.
    const persisted = persistLinkedShare(linkedShare, keyValue, key)
    setPendingShares((current) => [linkedShare, ...current.filter((item) => pendingShareKey(item) !== keyValue)].slice(0, 12))
    if (share.cid) setImportKeys((current) => ({ ...current, [share.cid ?? '']: key }))
    // Never overwrite the user's own home room here: it stamps every folder the user shares
    // (see appFolderActions.ts) and must stay stable across accepting shares from other people.
    // A share for a different room instead joins that room alongside the home room -- both stay
    // reachable afterwards since the app now joins every room in `roomIds` simultaneously (see
    // p2p.ts and Settings' "joined rooms" list).
    if (share.roomId !== settings.roomId) {
      // Adding the room to joinedRooms is what drives roomIds -> useMistShare, which now joins
      // every room in the set simultaneously (see p2p.ts) -- no separate "make this the active
      // room" nudge is needed.
      setJoinedRooms((current) => upsertJoinedRoom(current, {
        roomId: share.roomId,
        label: share.senderProfile?.name?.trim() || share.folderName || share.fileName || share.roomId,
        joinedAt: new Date().toISOString(),
      }, settings.roomId))
    }
    setSettings((current) => (current.autoConnect ? current : { ...current, autoConnect: true }))
    setCurrentFolderId(null)
    setSettingsOpen(false)
    setProfileOpen(false)
    setFolderPanelFolderId(null)
    setFolderPanelMode('details')
    setFolderPanelOpen(false)
    setDetailFileId(null)
    setSelectedFileId(null)
    setExpandedPreviewOpen(false)
    setNotice(persisted
      ? { tone: 'info', text: share.type === 'folder-share' && !share.cid ? '共有URLを読み込みました。共有ルームへ接続して参加承認をリクエストします' : '共有URLを読み込みました。共有ルームへ接続して取得を開始します' }
      : { tone: 'error', text: '共有情報のローカル保存に失敗しました(ブラウザの保存容量またはプライベートモードの可能性)。共有URLは保持されるため、再読み込みで再試行できます' })
    return persisted
  }

  function persistLinkedShare(linkedShare: PendingShare, keyValue: string, importKey: string): boolean {
    const storedShares = [linkedShare, ...loadPendingShares().filter((item) => pendingShareKey(item) !== keyValue)].slice(0, 12)
    const sharesSaved = savePendingShares(storedShares)
    const keysSaved = !linkedShare.cid || saveImportKeys({ ...loadImportKeys(), [linkedShare.cid]: importKey })
    return sharesSaved && keysSaved
  }

  function leaveJoinedRoom(roomId: string) {
    setJoinedRooms((current) => removeJoinedRoom(current, roomId))
    setNotice({ tone: 'info', text: '共有ルームから離脱しました' })
  }

  function selectFolder(folderId: string | null) {
    setCurrentFolderId(folderId)
    setNotice(clearStaleErrorNotice)
    setFolderPanelFolderId(null)
    setFolderNameDraft(null)
    setSelectedFileId(null)
    setDetailFileId(null)
    setExpandedPreviewOpen(false)
    setSettingsOpen(false)
    setProfileOpen(false)
    setFolderPanelOpen(false)
  }

  function openFile(file: FileRecord) {
    setSelectedFileId(file.id)
    setExpandedPreviewOpen(true)
    setSettingsOpen(false)
    setProfileOpen(false)
    setFolderPanelOpen(false)
    setDetailFileId(null)
  }

  function showFileDetails(file: FileRecord, anchor?: HTMLElement) {
    if (anchor) movePopover('detail', popoverPositionFromAnchor(anchor, 360))
    setDetailFileId(file.id)
    setSettingsOpen(false)
    setProfileOpen(false)
    setFolderPanelOpen(false)
  }

  function showFolderDetails(folder: FolderRecord, anchor?: HTMLElement) {
    if (anchor) movePopover('folder', popoverPositionFromAnchor(anchor, 360))
    setFolderPanelFolderId(folder.id)
    setFolderPanelMode('details')
    setFolderPanelOpen(true)
    setSettingsOpen(false)
    setProfileOpen(false)
    setDetailFileId(null)
  }

  function showFolderShare(folder: FolderRecord, anchor?: HTMLElement) {
    if (anchor) movePopover('folder', popoverPositionFromAnchor(anchor, 360))
    setFolderPanelFolderId(folder.id)
    setFolderPanelMode('share')
    setFolderPanelOpen(true)
    setSettingsOpen(false)
    setProfileOpen(false)
    setDetailFileId(null)
  }

  function openSettings(anchor?: HTMLElement) {
    if (anchor) movePopover('settings', popoverPositionFromAnchor(anchor, 330))
    setSettingsOpen(true)
    setProfileOpen(false)
    setDetailFileId(null)
    setFolderPanelOpen(false)
  }

  function openProfile(anchor?: HTMLElement) {
    if (anchor) movePopover('profile', popoverPositionFromAnchor(anchor, 320))
    setProfileOpen(true)
    setSettingsOpen(false)
    setDetailFileId(null)
    setFolderPanelOpen(false)
  }

  function openFolderPanel(anchor?: HTMLElement) {
    if (anchor) movePopover('folder', popoverPositionFromAnchor(anchor, 360))
    setFolderPanelFolderId(null)
    setFolderPanelMode('details')
    setFolderPanelOpen(true)
    setSettingsOpen(false)
    setProfileOpen(false)
    setDetailFileId(null)
  }

  function openFolderSharePanel(anchor?: HTMLElement) {
    if (anchor) movePopover('folder', popoverPositionFromAnchor(anchor, 360))
    setFolderPanelFolderId(null)
    setFolderPanelMode('share')
    setFolderPanelOpen(true)
    setSettingsOpen(false)
    setProfileOpen(false)
    setDetailFileId(null)
  }

  function movePopover(kind: PopoverKind, position: PopoverPosition) {
    setPopoverPositions((current) => ({ ...current, [kind]: position }))
  }

  function movePreview(direction: -1 | 1) {
    if (!selectedFileId || previewFiles.length === 0) return
    const currentIndex = Math.max(0, previewFiles.findIndex((file) => file.id === selectedFileId))
    setSelectedFileId(previewFiles[(currentIndex + direction + previewFiles.length) % previewFiles.length]?.id ?? selectedFileId)
  }

  function handlePreviewKey(event: KeyboardEvent) {
    if (event.key === 'Escape') setExpandedPreviewOpen(false)
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      movePreview(event.key === 'ArrowLeft' ? -1 : 1)
    }
  }

  return { acceptLinkedShare, copyText, handlePreviewKey, leaveJoinedRoom, movePopover, movePreview, openFile, openFolderPanel, openFolderSharePanel, openProfile, openSettings, saveProfileDraft, saveSettingsDraft, selectFolder, showFileDetails, showFolderDetails, showFolderShare }
}
