import type { FilePlacement } from '../vault/placement.js'
import type { BrowserDragItem, BrowserReorderTarget, BrowserViewMode, PendingShare, ProgressStatus, ShareImportProgress } from '../app/appTypes.js'
import type { SelectionActions } from '../app/appSelectionActions.js'
import type { FolderFetchState } from '../app/folderFetchState.js'
import type { FileRecord, FolderRecord } from '../storage/domain.js'

export type BrowserTableProps = {
  busy: string
  currentFolder: FolderRecord | null
  currentFolderId: string | null
  dragActive: boolean
  dragItem: BrowserDragItem | null
  dropTargetFolderId: string | null | undefined
  reorderTarget: BrowserReorderTarget | null
  fileRows: FileRecord[]
  fileDataUrls: Record<string, string>
  fileLoadProgress: Record<string, ProgressStatus>
  filePlacements?: Record<string, FilePlacement | undefined>
  folderRows: FolderRecord[]
  pendingFolderShares: PendingShare[]
  selection?: SelectionActions
  files: FileRecord[]
  folderNameDraft: string | null
  folderFetchState?: FolderFetchState | null
  shareImportProgress: Record<string, ShareImportProgress>
  viewMode: BrowserViewMode
  onCancelCreateFolder: () => void
  onOpenNetworkSettings?: () => void
  onRetryFolderFetch?: () => void
  onCancelPendingShare: (share: PendingShare) => void
  onConfirmCreateFolder: () => void
  onCreateFolder?: () => void
  onDownloadFile: (file: FileRecord) => void
  onDownloadFolder: (folder: FolderRecord) => void
  onDeleteFolder: (folder: FolderRecord) => void
  onDeleteFile: (file: FileRecord) => void
  onDrag: (event: DragEvent) => void
  onDrop: (event: DragEvent) => void
  onItemDragEnd: () => void
  onItemDragStart: (item: BrowserDragItem, event: DragEvent) => void
  onBrowserItemDragLeave: (target: BrowserDragItem, event: DragEvent) => void
  onBrowserItemDragOver: (target: BrowserDragItem, event: DragEvent) => void
  onBrowserItemDrop: (target: BrowserDragItem, event: DragEvent) => void
  onMoveTargetDragLeave: (folderId: string | null, event: DragEvent) => void
  onMoveTargetDragOver: (folderId: string | null, event: DragEvent) => void
  onMoveTargetDrop: (folderId: string | null, event: DragEvent) => void
  onFolderNameDraft: (value: string) => void
  onOpenFile: (file: FileRecord) => void
  onOpenFolderPanel?: (anchor?: HTMLElement) => void
  onOpenFolderSharePanel?: (anchor?: HTMLElement) => void
  onPreloadFile: (file: FileRecord) => void
  onRequestUpload?: () => void
  onSelectFolder: (folderId: string | null) => void
  onShareFile: (file: FileRecord) => void
  onShareFolder: (folder: FolderRecord, anchor?: HTMLElement) => void
  onShowFileDetails: (file: FileRecord, anchor?: HTMLElement) => void
  onShowFolderDetails: (folder: FolderRecord, anchor?: HTMLElement) => void
}

export type DraftFolderProps = {
  name: string
  onCancel: () => void
  onChange: (value: string) => void
  onConfirm: () => void
}
