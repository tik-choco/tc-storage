import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { CheckSquare, CloudOff, Download, FolderOpen, FolderPlus, Info, LoaderCircle, QrCode, RefreshCw, Settings, Share2, Trash2, Upload, X } from 'lucide-preact'
import { pendingShareKey, type BrowserDragItem } from '../app/appTypes.js'
import { emptySelectionActions } from '../app/appSelectionActions.js'
import { folderFetchMessage } from '../app/folderFetchState.js'
import { DropOverlay } from './BrowserDropOverlay.js'
import { FileRow, FolderRow, NewFolderRow, PendingFolderShareRow } from './BrowserRows.js'
import type { BrowserTableProps } from './BrowserTableTypes.js'
import { FileTile, FolderTile, NewFolderTile, PendingFolderShareTile } from './BrowserTiles.js'
import { ContextMenu, type ContextMenuItem } from './ContextMenu.js'

type BrowserMenuTarget =
  | { type: 'item'; item: BrowserDragItem; anchor: HTMLElement }
  | { type: 'pending'; key: string }
  | { type: 'background' }

type BrowserMenu = {
  position: { clientX: number; clientY: number }
  target: BrowserMenuTarget
  folderId: string | null
  viewMode: BrowserTableProps['viewMode']
}

type Marquee = {
  additive: boolean
  baseSelection: BrowserDragItem[]
  currentX: number
  currentY: number
  startX: number
  startY: number
}

type PendingLongPress = Marquee & {
  pointerId: number
  timer: number
}

const longPressDelayMs = 360
const longPressMoveTolerancePx = 10

export function FileTable(props: BrowserTableProps) {
  const isCurrentDropTarget = props.dropTargetFolderId === props.currentFolderId
  const selection = props.selection ?? emptySelectionActions
  const selectionRef = useRef(selection)
  const tableRef = useRef<HTMLDivElement>(null)
  const marqueeRef = useRef<Marquee | null>(null)
  const pendingLongPressRef = useRef<PendingLongPress | null>(null)
  const suppressClickRef = useRef(false)
  const [marquee, setMarquee] = useState<Marquee | null>(null)
  const [contextMenu, setContextMenu] = useState<BrowserMenu | null>(null)
  const marqueeStyle = marquee ? marqueeRect(marquee, tableRef.current) : null
  selectionRef.current = selection
  useEffect(() => () => cancelPendingLongPress(), [])
  useLayoutEffect(() => setContextMenu(null), [props.currentFolderId, props.viewMode])
  const tableProps = {
    ref: tableRef,
    onClickCapture: (event: MouseEvent) => {
      if (!suppressClickRef.current) return
      event.preventDefault()
      event.stopPropagation()
      suppressClickRef.current = false
    },
    onContextMenu: openContextMenu,
    onPointerCancel: (event: PointerEvent) => { cancelPendingLongPress(); finishMarquee(event) },
    onPointerDown: (event: PointerEvent) => beginPointerSelection(event),
    onPointerMove: (event: PointerEvent) => {
      if (marqueeRef.current) updateMarquee(event)
      else updatePendingLongPress(event)
    },
    onPointerUp: (event: PointerEvent) => { cancelPendingLongPress(); finishMarquee(event) },
  }

  const table = props.viewMode === 'grid' ? (
    <div {...tableProps} class={`table table-grid drop-zone ${marquee ? 'marquee-active' : ''} ${props.dragActive ? 'drag-active' : ''} ${isCurrentDropTarget ? 'drop-target' : ''}`} role="list" aria-label="Files and folders" onDragEnter={props.onDrag} onDragOver={props.onDrag} onDragLeave={props.onDrag} onDrop={props.onDrop}>
      {props.dragActive ? <DropOverlay folder={props.currentFolder} /> : null}
      {marqueeStyle ? <div class="selection-marquee" style={marqueeStyle} /> : null}
      {props.folderNameDraft !== null ? <NewFolderTile name={props.folderNameDraft} onCancel={props.onCancelCreateFolder} onChange={props.onFolderNameDraft} onConfirm={props.onConfirmCreateFolder} /> : null}
      {props.pendingFolderShares.map((share) => <PendingFolderShareTile busy={Boolean(share.cid) && props.busy === `import-${share.cid}`} progress={props.shareImportProgress[pendingShareKey(share)]} share={share} onCancelShare={props.onCancelPendingShare} key={pendingShareKey(share)} />)}
      {props.folderRows.map((folder) => <FolderTile selected={selection.isItemSelected({ type: 'folder', id: folder.id })} selectionActive={selection.selectedCount > 0} dragItem={props.dragItem} dropTargetFolderId={props.dropTargetFolderId} folder={folder} files={props.files} fileDataUrls={props.fileDataUrls} reorderTarget={props.reorderTarget} shareBusy={props.busy === 'share'} onDeleteFolder={props.onDeleteFolder} onDownloadFolder={props.onDownloadFolder} onDragEnd={props.onItemDragEnd} onDragStart={props.onItemDragStart} onItemDragLeave={props.onBrowserItemDragLeave} onItemDragOver={props.onBrowserItemDragOver} onItemDrop={props.onBrowserItemDrop} onSelectFolder={props.onSelectFolder} onSelectItem={selection.toggleItemSelection} onShareFolder={props.onShareFolder} onShowFolderDetails={props.onShowFolderDetails} key={folder.id} />)}
      {props.fileRows.map((file) => <FileTile selected={selection.isItemSelected({ type: 'file', id: file.id })} selectionActive={selection.selectedCount > 0} busy={props.busy === `file-share-${file.id}`} dataUrl={props.fileDataUrls[file.id]} dragItem={props.dragItem} file={file} placement={props.filePlacements?.[file.id]} progress={props.fileLoadProgress[file.id]} reorderTarget={props.reorderTarget} onDeleteFile={props.onDeleteFile} onDownloadFile={props.onDownloadFile} onDragEnd={props.onItemDragEnd} onDragStart={props.onItemDragStart} onItemDragLeave={props.onBrowserItemDragLeave} onItemDragOver={props.onBrowserItemDragOver} onItemDrop={props.onBrowserItemDrop} onOpenFile={props.onOpenFile} onPreloadFile={props.onPreloadFile} onSelectItem={selection.toggleItemSelection} onShareFile={props.onShareFile} onShowFileDetails={props.onShowFileDetails} key={file.id} />)}
      {props.pendingFolderShares.length === 0 && props.folderRows.length === 0 && props.fileRows.length === 0 ? <EmptyFolderState className="empty-row tile-empty" {...props} /> : null}
    </div>
  ) : (
    <div {...tableProps} class={`table drop-zone ${marquee ? 'marquee-active' : ''} ${props.dragActive ? 'drag-active' : ''} ${isCurrentDropTarget ? 'drop-target' : ''}`} role="table" aria-label="Files and folders" onDragEnter={props.onDrag} onDragOver={props.onDrag} onDragLeave={props.onDrag} onDrop={props.onDrop}>
      {props.dragActive ? <DropOverlay folder={props.currentFolder} /> : null}
      {marqueeStyle ? <div class="selection-marquee" style={marqueeStyle} /> : null}
      <div class="table-row table-head" role="row">
        <span><input type="checkbox" checked={selection.allVisibleSelected} onChange={() => selection.toggleSelectAllVisible()} aria-label="Select all visible items" /></span>
        <span>Name</span>
        <span>Status</span>
        <span>Size</span>
        <span>Updated</span>
        <span>Actions</span>
      </div>
      {props.folderNameDraft !== null ? <NewFolderRow name={props.folderNameDraft} onCancel={props.onCancelCreateFolder} onChange={props.onFolderNameDraft} onConfirm={props.onConfirmCreateFolder} /> : null}
      {props.pendingFolderShares.map((share) => <PendingFolderShareRow busy={Boolean(share.cid) && props.busy === `import-${share.cid}`} progress={props.shareImportProgress[pendingShareKey(share)]} share={share} onCancelShare={props.onCancelPendingShare} key={pendingShareKey(share)} />)}
      {props.folderRows.map((folder) => <FolderRow selected={selection.isItemSelected({ type: 'folder', id: folder.id })} dragItem={props.dragItem} dropTargetFolderId={props.dropTargetFolderId} folder={folder} files={props.files} fileDataUrls={props.fileDataUrls} reorderTarget={props.reorderTarget} shareBusy={props.busy === 'share'} onDeleteFolder={props.onDeleteFolder} onDownloadFolder={props.onDownloadFolder} onDragEnd={props.onItemDragEnd} onDragStart={props.onItemDragStart} onItemDragLeave={props.onBrowserItemDragLeave} onItemDragOver={props.onBrowserItemDragOver} onItemDrop={props.onBrowserItemDrop} onSelectFolder={props.onSelectFolder} onSelectItem={selection.toggleItemSelection} onShareFolder={props.onShareFolder} onShowFolderDetails={props.onShowFolderDetails} key={folder.id} />)}
      {props.fileRows.map((file) => <FileRow selected={selection.isItemSelected({ type: 'file', id: file.id })} busy={props.busy === `file-share-${file.id}`} dragItem={props.dragItem} file={file} placement={props.filePlacements?.[file.id]} progress={props.fileLoadProgress[file.id]} reorderTarget={props.reorderTarget} onDeleteFile={props.onDeleteFile} onDownloadFile={props.onDownloadFile} onDragEnd={props.onItemDragEnd} onDragStart={props.onItemDragStart} onItemDragLeave={props.onBrowserItemDragLeave} onItemDragOver={props.onBrowserItemDragOver} onItemDrop={props.onBrowserItemDrop} onOpenFile={props.onOpenFile} onSelectItem={selection.toggleItemSelection} onShareFile={props.onShareFile} onShowFileDetails={props.onShowFileDetails} key={file.id} />)}
      {props.pendingFolderShares.length === 0 && props.folderRows.length === 0 && props.fileRows.length === 0 ? <EmptyFolderState className="empty-row" {...props} /> : null}
    </div>
  )

  const menuItems = contextMenu && contextMenu.folderId === props.currentFolderId && contextMenu.viewMode === props.viewMode
    ? getContextMenuItems(contextMenu.target)
    : []

  return (
    <>
      {table}
      {contextMenu && menuItems.length > 0 ? <ContextMenu position={contextMenu.position} items={menuItems} onClose={() => setContextMenu(null)} /> : null}
    </>
  )

  function openContextMenu(event: MouseEvent): void {
    if (marqueeRef.current || suppressClickRef.current || pendingLongPressRef.current) {
      event.preventDefault()
      return
    }
    const element = event.target
    if (event.shiftKey || !(element instanceof Element) || element.closest('input,textarea,select,[contenteditable]')) {
      setContextMenu(null)
      return
    }
    event.preventDefault()
    let target: BrowserMenuTarget = { type: 'background' }
    const anchor = element.closest<HTMLElement>('[data-select-type][data-select-id]')
    const type = anchor?.dataset.selectType
    const id = anchor?.dataset.selectId
    const pending = element.closest<HTMLElement>('[data-pending-share-key]')
    if (anchor && id && (type === 'file' || type === 'folder')) {
      const item: BrowserDragItem = { type, id }
      if (!selection.isItemSelected(item)) selection.setSelection([item])
      target = { type: 'item', item, anchor }
    } else if (pending?.dataset.pendingShareKey) {
      target = { type: 'pending', key: pending.dataset.pendingShareKey }
    }
    setContextMenu({
      position: { clientX: event.clientX, clientY: event.clientY },
      target,
      folderId: props.currentFolderId,
      viewMode: props.viewMode,
    })
  }

  function getContextMenuItems(target: BrowserMenuTarget): ContextMenuItem[] {
    if (target.type === 'item') {
      const { item, anchor } = target
      if (selection.isItemSelected(item) && selection.selectedCount > 1) {
        return [
          { label: `${selection.selectedCount} items selected`, disabled: true, onSelect: () => {} },
          { label: 'Send', icon: <QrCode size={16} />, disabled: !selection.canHandoff, onSelect: selection.handoffSelection },
          { label: 'Delete selected', icon: <Trash2 size={16} />, danger: true, onSelect: selection.requestDeleteSelection },
          { label: 'Clear selection', icon: <X size={16} />, onSelect: selection.clearSelection },
        ]
      }
      if (item.type === 'file') {
        const file = props.fileRows.find((row) => row.id === item.id)
        if (!file) return []
        return [
          { label: 'Open', icon: <FolderOpen size={16} />, onSelect: () => props.onOpenFile(file) },
          { label: 'Download', icon: <Download size={16} />, onSelect: () => props.onDownloadFile(file) },
          { label: 'Share', icon: <Share2 size={16} />, disabled: props.busy === `file-share-${file.id}`, onSelect: () => props.onShareFile(file) },
          { label: 'Details', icon: <Info size={16} />, onSelect: () => props.onShowFileDetails(file, anchor) },
          { separator: true },
          { label: 'Delete', icon: <Trash2 size={16} />, danger: true, onSelect: () => props.onDeleteFile(file) },
        ]
      }
      const folder = props.folderRows.find((row) => row.id === item.id)
      if (!folder) return []
      return [
        { label: 'Open', icon: <FolderOpen size={16} />, onSelect: () => props.onSelectFolder(folder.id) },
        { label: 'Download as ZIP', icon: <Download size={16} />, onSelect: () => props.onDownloadFolder(folder) },
        { label: 'Share', icon: <Share2 size={16} />, disabled: props.busy === 'share', onSelect: () => props.onShareFolder(folder, anchor) },
        { label: 'Details', icon: <Info size={16} />, onSelect: () => props.onShowFolderDetails(folder, anchor) },
        { separator: true },
        { label: 'Delete', icon: <Trash2 size={16} />, danger: true, onSelect: () => props.onDeleteFolder(folder) },
      ]
    }
    if (target.type === 'pending') {
      const share = props.pendingFolderShares.find((row) => pendingShareKey(row) === target.key)
      if (!share) return []
      return [
        { label: 'Cancel pending share', icon: <X size={16} />, danger: true, disabled: Boolean(share.cid) && props.busy === `import-${share.cid}`, onSelect: () => props.onCancelPendingShare(share) },
      ]
    }
    const folder = props.currentFolder
    const items: ContextMenuItem[] = [
      { label: 'New folder', icon: <FolderPlus size={16} />, disabled: !props.onCreateFolder || Boolean(props.currentFolderId && !folder), onSelect: () => props.onCreateFolder?.() },
      { label: 'Upload files', icon: <Upload size={16} />, disabled: !props.onRequestUpload || !folder || props.busy === 'upload', onSelect: () => props.onRequestUpload?.() },
      { label: selection.allVisibleSelected ? 'Deselect all' : 'Select all', icon: <CheckSquare size={16} />, disabled: !props.selection || props.fileRows.length + props.folderRows.length === 0, onSelect: selection.toggleSelectAllVisible },
    ]
    if (folder) items.push(
      { separator: true },
      { label: 'Folder details', icon: <Info size={16} />, disabled: !props.onOpenFolderPanel, onSelect: () => props.onOpenFolderPanel?.() },
      { label: 'Share folder', icon: <Share2 size={16} />, disabled: !props.onOpenFolderSharePanel || props.busy === 'share', onSelect: () => props.onOpenFolderSharePanel?.() },
      { label: 'Download folder as ZIP', icon: <Download size={16} />, onSelect: () => props.onDownloadFolder(folder) },
    )
    return items
  }

  function beginPointerSelection(event: PointerEvent): void {
    if (event.pointerType === 'touch' || event.pointerType === 'pen') {
      scheduleLongPressSelection(event)
      return
    }
    beginMarquee(event)
  }

  function beginMarquee(event: PointerEvent, allowSelectableItem = false): void {
    if (event.button !== 0 || !tableRef.current || isActionClick(event)) return
    const target = event.target
    if (!allowSelectableItem && target instanceof Element && target.closest('.selectable-item')) return
    event.preventDefault()
    startMarquee({
      additive: event.metaKey || event.ctrlKey,
      baseSelection: selectionRef.current.selectedItems,
      currentX: event.clientX,
      currentY: event.clientY,
      startX: event.clientX,
      startY: event.clientY,
    }, event.pointerId)
  }

  function scheduleLongPressSelection(event: PointerEvent): void {
    if (event.button !== 0 || !tableRef.current || isLongPressBlocked(event)) return
    cancelPendingLongPress()
    const pending = {
      additive: false,
      baseSelection: selectionRef.current.selectedItems,
      currentX: event.clientX,
      currentY: event.clientY,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      timer: 0,
    }
    pending.timer = window.setTimeout(() => {
      if (pendingLongPressRef.current?.pointerId !== pending.pointerId) return
      pendingLongPressRef.current = null
      suppressNextClick()
      startMarquee(pending, pending.pointerId)
    }, longPressDelayMs)
    pendingLongPressRef.current = pending
  }

  function startMarquee(next: Marquee, pointerId: number): void {
    if (!tableRef.current) return
    marqueeRef.current = next
    tableRef.current.setPointerCapture(pointerId)
    setMarquee(next)
    applyMarqueeSelection(next)
  }

  function updatePendingLongPress(event: PointerEvent): void {
    const pending = pendingLongPressRef.current
    if (!pending || pending.pointerId !== event.pointerId) return
    pending.currentX = event.clientX
    pending.currentY = event.clientY
    if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) > longPressMoveTolerancePx) {
      cancelPendingLongPress()
    }
  }

  function updateMarquee(event: PointerEvent): void {
    if (!marqueeRef.current || !tableRef.current) return
    event.preventDefault()
    const next = { ...marqueeRef.current, currentX: event.clientX, currentY: event.clientY }
    marqueeRef.current = next
    setMarquee(next)
    applyMarqueeSelection(next)
  }

  function finishMarquee(event: PointerEvent): void {
    if (!marqueeRef.current) return
    updateMarquee(event)
    const table = tableRef.current
    if (table?.hasPointerCapture(event.pointerId)) {
      table.releasePointerCapture(event.pointerId)
    }
    marqueeRef.current = null
    setMarquee(null)
  }

  function applyMarqueeSelection(next: Marquee): void {
    if (!tableRef.current) return
    const selectedByMarquee = intersectingItems(tableRef.current, next)
    selectionRef.current.setSelection(next.additive ? [...next.baseSelection, ...selectedByMarquee] : selectedByMarquee)
  }

  function cancelPendingLongPress(): void {
    if (pendingLongPressRef.current) window.clearTimeout(pendingLongPressRef.current.timer)
    pendingLongPressRef.current = null
  }

  function suppressNextClick(): void {
    suppressClickRef.current = true
    window.setTimeout(() => { suppressClickRef.current = false }, 500)
  }
}

/** A folder can look empty only because its shared data has not arrived yet; say so instead of
 * claiming it is empty, and offer a retry and a way to the network settings. */
function EmptyFolderState(props: BrowserTableProps & { className: string }) {
  const state = props.folderFetchState
  if (!state) return <div class={props.className}>No files or folders</div>
  const message = folderFetchMessage(state)
  const loading = state.status === 'loading'
  return (
    <div class={`${props.className} folder-fetch-state ${state.status}`} role="status" aria-live="polite">
      {loading ? <LoaderCircle size={22} class="folder-fetch-icon spinning" /> : <CloudOff size={22} class="folder-fetch-icon" />}
      <strong>{message.title}</strong>
      <p>{message.body}</p>
      <div class="folder-fetch-actions">
        {!loading && state.canRetry && props.onRetryFolderFetch ? <button type="button" onClick={props.onRetryFolderFetch}><RefreshCw size={15} />再試行</button> : null}
        {props.onOpenNetworkSettings ? <button type="button" onClick={props.onOpenNetworkSettings}><Settings size={15} />ネットワーク設定</button> : null}
      </div>
    </div>
  )
}

function marqueeRect(marquee: Marquee, table: HTMLElement | null): Record<string, string> | null {
  if (!table) return null
  const tableRect = table.getBoundingClientRect()
  const left = Math.min(marquee.startX, marquee.currentX) - tableRect.left
  const top = Math.min(marquee.startY, marquee.currentY) - tableRect.top
  return {
    height: `${Math.abs(marquee.currentY - marquee.startY)}px`,
    left: `${left}px`,
    top: `${top}px`,
    width: `${Math.abs(marquee.currentX - marquee.startX)}px`,
  }
}

function intersectingItems(table: HTMLElement, marquee: Marquee): BrowserDragItem[] {
  const rect = {
    bottom: Math.max(marquee.startY, marquee.currentY),
    left: Math.min(marquee.startX, marquee.currentX),
    right: Math.max(marquee.startX, marquee.currentX),
    top: Math.min(marquee.startY, marquee.currentY),
  }
  return [...table.querySelectorAll<HTMLElement>('[data-select-type][data-select-id]')]
    .filter((element) => intersects(rect, element.getBoundingClientRect()))
    .map((element) => ({ type: element.dataset.selectType as BrowserDragItem['type'], id: element.dataset.selectId ?? '' }))
    .filter((item) => item.id)
}

function intersects(a: { bottom: number; left: number; right: number; top: number }, b: DOMRect): boolean {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top
}

function isActionClick(event: MouseEvent): boolean {
  const target = event.target
  return target instanceof Element && Boolean(target.closest('button,input,a,select,textarea'))
}

function isLongPressBlocked(event: PointerEvent): boolean {
  const target = event.target
  return target instanceof Element && Boolean(target.closest('input,a,select,textarea,.row-actions'))
}
