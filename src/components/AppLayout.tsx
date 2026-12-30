import type { AppController } from '../app/useAppController.js'
import { BrowserPanel } from './BrowserPanel.js'
import { DeleteConfirmPanel, DownloadConfirmPanel } from './DeleteConfirmPanel.js'
import { FolderPanel } from './DetailPanel.js'
import { DraggablePopover } from './FloatingPopover.js'
import { Onboarding } from './Onboarding.js'
import { ExpandedPreview, FileDetailPanel } from './Preview.js'
import { ProfilePanel, SettingsPanel } from './SettingsPanels.js'
import { Sidebar } from './Sidebar.js'
import { TrashPanel } from './TrashPanel.js'
import { trashText } from './trashText.js'
import { TopSummary } from './TopSummary.js'
import { QuickHandoffPanel } from './QuickHandoffPanel.js'
import { DeviceSavePanel } from './DeviceSavePanel.js'

interface AppLayoutProps {
  controller: AppController
}

export function AppLayout({ controller: c }: AppLayoutProps) {
  return (
    <main class="app-shell">
      <Sidebar
        avatarUrl={c.avatarUrl}
        currentFolderId={c.currentFolderId}
        dragItem={c.dragItem}
        dropTargetFolderId={c.dropTargetFolderId}
        snapshot={c.snapshot}
        themePreference={c.themePreference}
        onItemDragEnd={c.endItemDrag}
        onItemDragStart={c.beginItemDrag}
        onMoveTargetDragLeave={c.handleMoveTargetDragLeave}
        onMoveTargetDragOver={c.handleMoveTargetDragOver}
        onMoveTargetDrop={c.handleMoveTargetDrop}
        onOpenProfile={c.openProfile}
        onOpenSettings={c.openSettings}
        onOpenTrash={() => c.setTrashOpen(true)}
        onSelectFolder={c.selectFolder}
        onToggleTheme={c.toggleTheme}
      />
      <section class="main-column">
        {c.identityError ? <p class="identity-error" role="alert">{c.identityError}</p> : null}
        <BrowserPanel
          busy={c.busy}
          currentFolder={c.currentFolder}
          currentFolderId={c.currentFolderId}
          dragActive={c.dragActive}
          dragItem={c.dragItem}
          dropTargetFolderId={c.dropTargetFolderId}
          fileDataUrls={c.fileDataUrls}
          fileLoadProgress={c.fileLoadProgress}
          filePlacements={c.filePlacements}
          fileRows={c.fileRows}
          folderNameDraft={c.folderNameDraft}
          folderRows={c.folderRows}
          pendingFolderShares={c.pendingFolderShares}
          folderFetchState={c.folderFetchState}
          onOpenNetworkSettings={() => c.openSettings()}
          onRetryFolderFetch={c.retryFolderFetch}
          files={c.files}
          query={c.query}
          reorderTarget={c.reorderTarget}
          sortMode={c.browserSortMode}
          snapshot={c.snapshot}
          selection={c.selection}
          shareImportProgress={c.shareImportProgress}
          viewMode={c.browserViewMode}
          onBrowserItemDragLeave={c.handleBrowserItemDragLeave}
          onBrowserItemDragOver={c.handleBrowserItemDragOver}
          onBrowserItemDrop={c.handleBrowserItemDrop}
          onCancelCreateFolder={c.cancelCreateFolder}
          onCancelPendingShare={c.cancelPendingShare}
          onConfirmCreateFolder={c.confirmCreateFolder}
          onCreateFolder={c.beginCreateFolder}
          onDownloadFile={c.requestDownloadFile}
          onDownloadFolder={c.requestDownloadFolder}
          onDeleteFolder={c.requestDeleteFolder}
          onDeleteFile={c.requestDeleteFile}
          onDrag={c.handleDrag}
          onDrop={c.handleDrop}
          onFolderNameDraft={c.setFolderNameDraft}
          onItemDragEnd={c.endItemDrag}
          onItemDragStart={c.beginItemDrag}
          onMoveTargetDragLeave={c.handleMoveTargetDragLeave}
          onMoveTargetDragOver={c.handleMoveTargetDragOver}
          onMoveTargetDrop={c.handleMoveTargetDrop}
          onOpenFile={c.openFile}
          onOpenFolderPanel={c.openFolderPanel}
          onOpenFolderSharePanel={c.openFolderSharePanel}
          onPreloadFile={c.preloadFileContent}
          onQuery={c.setQuery}
          onReceiveHandoff={c.quickHandoff.openReceive}
          onSendLocalHandoff={c.quickHandoff.openSend}
          onSelectFolder={c.selectFolder}
          onSortMode={c.setBrowserSortMode}
          onShareFile={(file) => void c.shareFile(file)}
          onShareFolder={c.showFolderShare}
          onShowFileDetails={c.showFileDetails}
          onShowFolderDetails={c.showFolderDetails}
          onUploadFiles={(list) => void c.uploadFiles(list)}
          onViewMode={c.setBrowserViewMode}
        />
      </section>
      <TopSummary autoConnect={c.settings.autoConnect} currentFolderName={c.currentFolder?.name ?? null} currentFolderStorageUsed={c.currentFolderStorageUsed} downloadProgress={c.downloadProgress} networkState={c.networkState} notice={c.notice} storageUsed={c.storageUsed} />
      {renderFolderPanel(c)}
      {renderProfilePanel(c)}
      {renderSettingsPanel(c)}
      {renderFileDetailPanel(c)}
      {renderDeleteConfirmPanel(c)}
      {renderTrashPanel(c)}
      {renderDownloadConfirmPanel(c)}
      {c.expandedPreviewOpen && c.selectedPreviewFile ? (
        <ExpandedPreview
          file={c.selectedPreviewFile}
          files={c.previewFilesWithContent}
          index={c.selectedFileIndex}
          canLoadFile={c.canOpenFileContent}
          loadFailureByFileId={c.fileLoadFailures}
          loadingProgressByFileId={c.fileLoadProgress}
          onRetryLoad={(file) => void c.retryFileContent(file)}
          onOpenNetworkSettings={() => { c.setExpandedPreviewOpen(false); c.openSettings() }}
          loadingProgress={c.selectedPreviewProgress}
          total={c.previewFiles.length}
          onClose={() => c.setExpandedPreviewOpen(false)}
          onPrevious={() => c.movePreview(-1)}
          onNext={() => c.movePreview(1)}
          onDownload={c.requestDownloadFile}
          onPreloadFile={c.preloadFileContent}
          onSaveText={c.saveTextFileContent}
          onSendFileToApp={c.sendFileToApp}
        />
      ) : null}
      {c.onboardingOpen ? (
        <Onboarding
          initialProfileName={c.settingsDraft.profileName}
          onSaveProfileName={c.saveOnboardingProfileName}
          onClose={c.closeOnboarding}
        />
      ) : null}
      {c.deviceSaves.entries[0] ? (
        <div class="floating-popover-layer device-save-layer">
          <div class="floating-popover confirm-popover centered-popover" role="dialog" aria-modal="true" aria-label="Save to device">
            <div class="floating-popover-content">
              <DeviceSavePanel key={c.deviceSaves.entries[0].id} entry={c.deviceSaves.entries[0]} count={c.deviceSaves.entries.length} onRemove={c.deviceSaves.remove} />
            </div>
          </div>
        </div>
      ) : null}
      {c.quickHandoff.view ? <QuickHandoffPanel handoff={c.quickHandoff} /> : null}
    </main>
  )
}

function renderFolderPanel(c: AppController) {
  if (!c.folderPanelOpen) return null
  return (
    <div class="floating-popover-layer" onMouseDown={() => c.setFolderPanelOpen(false)}>
      <DraggablePopover className="folder-popover" position={c.popoverPositions.folder} onMove={(position) => c.movePopover('folder', position)}>
        <FolderPanel
          folder={c.folderPanelFolder}
          mode={c.folderPanelMode}
          accessMode={c.folderPanelAccessMode}
          accessRequests={c.folderPanelAccessRequests}
          shareUrl={c.folderShareUrl}
          syncPeers={c.folderPanelPeers}
          escrowView={c.folderEscrowView}
          escrowAppRoomIds={c.escrowAppRoomIds}
          onOpenSettings={() => c.openSettings()}
          onEscrowChange={(setting) => { if (c.folderPanelFolder) c.configureFolderEscrow(c.folderPanelFolder.id, setting) }}
          onAccessModeChange={(mode) => {
            const folderId = c.folderPanelFolder?.id
            if (folderId) c.setFolderAccessModes((current) => ({ ...current, [folderId]: mode }))
          }}
          onApproveAccess={(request) => void c.approveFolderAccess(request)}
          onCopy={c.copyText}
          keepOffline={c.folderPanelFolder ? c.keepOfflineState(c.folderPanelFolder) : undefined}
          onKeepOffline={(folder, on) => c.setKeepOffline(folder.id, on)}
          onDownloadFolder={c.requestDownloadFolder}
          onDeleteFolder={c.deleteCurrentFolder}
          onPatchFolder={c.patchCurrentFolder}
          onRejectAccess={c.rejectFolderAccess}
        />
      </DraggablePopover>
    </div>
  )
}

function renderProfilePanel(c: AppController) {
  if (!c.profileOpen) return null
  return (
    <div class="floating-popover-layer" onMouseDown={() => c.setProfileOpen(false)}>
      <DraggablePopover className="profile-popover" position={c.popoverPositions.profile} onMove={(position) => c.movePopover('profile', position)}>
        <ProfilePanel
          avatarImages={c.profileAvatarImages}
          avatarPreviewUrl={c.draftAvatarUrl}
          draft={c.settingsDraft}
          onDraft={c.setSettingsDraft}
          onClose={() => c.setProfileOpen(false)}
          onOpenAvatarImages={c.openProfileAvatarImages}
          onSave={c.saveProfileDraft}
          onSelectAvatarImage={c.selectProfileAvatarImage}
        />
      </DraggablePopover>
    </div>
  )
}

function renderSettingsPanel(c: AppController) {
  if (!c.settingsOpen) return null
  return (
    <div class="floating-popover-layer" onMouseDown={() => c.setSettingsOpen(false)}>
      <DraggablePopover className="settings-popover" position={c.popoverPositions.settings} onMove={(position) => c.movePopover('settings', position)}>
        <SettingsPanel
          draft={c.settingsDraft}
          autoConnect={c.settings.autoConnect}
          joinedRooms={c.joinedRooms}
          lastFetchFailure={c.lastFetchFailure}
          networkState={c.networkState}
          onDraft={c.setSettingsDraft}
          onClose={() => c.setSettingsOpen(false)}
          onLeaveRoom={c.leaveJoinedRoom}
          onSave={c.saveSettingsDraft}
        />
      </DraggablePopover>
    </div>
  )
}

function renderFileDetailPanel(c: AppController) {
  if (!c.detailFileWithContent) return null
  return (
    <div class="floating-popover-layer" onMouseDown={() => c.setDetailFileId(null)}>
      <DraggablePopover className="file-detail-popover" position={c.popoverPositions.detail} onMove={(position) => c.movePopover('detail', position)}>
        <FileDetailPanel
          file={c.detailFileWithContent}
          placement={c.filePlacements[c.detailFileWithContent.id]}
          keepOffline={c.keepOfflineState({ id: c.detailFileWithContent.id, parentId: c.detailFileWithContent.folderId, size: c.detailFileWithContent.size })}
          onKeepOffline={(file, on) => c.setKeepOffline(file.id, on)}
          busy={c.busy === `file-share-${c.detailFileWithContent.id}`}
          shareKey={c.fileShareKeys[c.detailFileWithContent.id] ?? ''}
          shareUrl={c.fileShareUrl}
          syncPeers={c.detailFolderPeers}
          onClose={() => c.setDetailFileId(null)}
          onCopy={c.copyText}
          onDownload={c.requestDownloadFile}
          onDelete={c.requestDeleteFile}
          onRename={c.renameFile}
          onShare={(file) => void c.shareFile(file)}
          onHandoff={file => { c.setDetailFileId(null); void c.quickHandoff.sendStored([file]) }}
        />
      </DraggablePopover>
    </div>
  )
}

function renderDeleteConfirmPanel(c: AppController) {
  if (!c.deleteRequest) return null
  return (
    <div class="floating-popover-layer" onMouseDown={() => c.setDeleteRequest(null)}>
      <div class="floating-popover confirm-popover centered-popover" onMouseDown={(event) => event.stopPropagation()}>
        <div class="floating-popover-content">
        <DeleteConfirmPanel request={c.deleteRequest} onCancel={() => c.setDeleteRequest(null)} onConfirm={c.confirmDelete} />
        </div>
      </div>
    </div>
  )
}

function renderTrashPanel(c: AppController) {
  if (!c.trashOpen) return null
  return (
    <div class="floating-popover-layer" onMouseDown={() => c.setTrashOpen(false)}>
      <div class="floating-popover confirm-popover trash-popover centered-popover" role="dialog" aria-modal="true" aria-label={trashText().title} onMouseDown={(event) => event.stopPropagation()}>
        <div class="floating-popover-content">
          <TrashPanel items={c.trashItems} onClose={() => c.setTrashOpen(false)} onPurge={c.purgeTrashItems} onRestore={c.restoreTrashItem} />
        </div>
      </div>
    </div>
  )
}

function renderDownloadConfirmPanel(c: AppController) {
  if (!c.downloadConfirmRequest) return null
  return (
    <div class="floating-popover-layer" onMouseDown={() => c.setDownloadConfirmRequest(null)}>
      <div class="floating-popover confirm-popover centered-popover" onMouseDown={(event) => event.stopPropagation()}>
        <div class="floating-popover-content">
          <DownloadConfirmPanel request={c.downloadConfirmRequest} onCancel={() => c.setDownloadConfirmRequest(null)} onConfirm={c.confirmDownload} />
        </div>
      </div>
    </div>
  )
}
