import { ChevronLeft, ChevronRight, Download, X } from 'lucide-preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import type { FileLoadFailure } from '../app/fileContentFailure.js'
import type { ProgressStatus } from '../app/appTypes.js'
import { formatBytes, type FileRecord } from '../storage/domain.js'
import type { HandoffApp } from '../storage/fileHandoff.js'
import { PreviewContent } from './PreviewContent.js'

const IDLE_DELAY_MS = 2500

interface ExpandedPreviewShellProps {
  canNavigate: boolean
  canZoom: boolean
  clearMousePan: () => void
  closeFromEmptySpace: (event: MouseEvent) => void
  file: FileRecord
  flowBodyRef: { current: HTMLDivElement | null }
  flowEnabled: boolean
  flowFiles: FileRecord[]
  flowItemRefs: { current: Record<string, HTMLElement | null> }
  flowListStyle?: { width: string }
  handleMouseDown: (event: MouseEvent) => void
  handleMouseMove: (event: MouseEvent) => void
  handleTouchEnd: (event: TouchEvent) => void
  handleTouchMove: (event: TouchEvent) => void
  handleTouchStart: (event: TouchEvent) => void
  handleWheel: (event: WheelEvent) => void
  imageStyle?: Record<string, string | undefined>
  index: number
  canLoadFile: (file: FileRecord) => boolean
  loadFailureByFileId: Record<string, FileLoadFailure>
  loadingProgress?: ProgressStatus
  loadingProgressByFileId: Record<string, ProgressStatus>
  mode: 'single' | 'flow'
  onClose: () => void
  onDownload: (file: FileRecord) => void | Promise<void>
  onNext: () => void
  onOpenNetworkSettings: () => void
  onPrevious: () => void
  onRetryLoad: (file: FileRecord) => void
  onSaveText?: (file: FileRecord, text: string) => Promise<void>
  onSendFileToApp?: (file: FileRecord, app: HandoffApp) => Promise<void>
  setMode: (mode: 'single' | 'flow') => void
  total: number
}

export function ExpandedPreviewShell(props: ExpandedPreviewShellProps) {
  const [idle, setIdle] = useState(false)
  const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const wake = () => {
      setIdle(false)
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
      idleTimerRef.current = setTimeout(() => setIdle(true), IDLE_DELAY_MS)
    }
    wake()
    window.addEventListener('mousemove', wake)
    return () => {
      window.removeEventListener('mousemove', wake)
      if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
    }
  }, [])

  const loadProps = (file: FileRecord) => ({
    canLoad: props.canLoadFile(file),
    loadFailure: props.loadFailureByFileId[file.id],
    onOpenNetworkSettings: props.onOpenNetworkSettings,
    onRetryLoad: props.onRetryLoad,
  })

  return (
    <section class={`preview-modal ${props.canZoom ? 'zoomable' : ''} ${props.flowEnabled ? 'flow-mode' : ''} ${idle ? 'idle' : ''}`} role="dialog" aria-modal="true" aria-label={props.file.name} onClick={props.closeFromEmptySpace}>
      <header class="preview-modal-top">
        <div>
          <span>Preview</span>
          <strong>{props.file.name}</strong>
          <small>{props.index >= 0 ? `${props.index + 1} / ${props.total}` : `1 / ${props.total}`} · {formatBytes(props.file.size)}</small>
        </div>
        <div class="preview-modal-actions">
          {props.canNavigate ? (
            <div class="preview-mode-toggle" role="group" aria-label="Preview mode">
              <button type="button" class={props.mode === 'single' ? 'selected' : ''} aria-pressed={props.mode === 'single'} onClick={() => props.setMode('single')}>Single</button>
              <button type="button" class={props.mode === 'flow' ? 'selected' : ''} aria-pressed={props.mode === 'flow'} onClick={() => props.setMode('flow')}>Flow</button>
            </div>
          ) : null}
          <button onClick={() => props.onDownload(props.file)} title="Download"><Download size={18} /></button>
          <button onClick={props.onClose} title="Close"><X size={18} /></button>
        </div>
      </header>
      {props.flowEnabled ? null : <button class="preview-nav previous" onClick={props.onPrevious} disabled={!props.canNavigate} title="Previous file"><ChevronLeft size={26} /></button>}
      <div
        ref={props.flowBodyRef}
        class={`preview-modal-body ${props.flowEnabled ? 'flow-body' : ''}`}
        onClick={props.closeFromEmptySpace}
        onMouseDown={props.handleMouseDown}
        onMouseLeave={props.clearMousePan}
        onMouseMove={props.handleMouseMove}
        onMouseUp={props.clearMousePan}
        onWheel={props.handleWheel}
        onTouchStart={props.handleTouchStart}
        onTouchMove={props.handleTouchMove}
        onTouchEnd={props.handleTouchEnd}
      >
        {props.flowEnabled ? (
          <div class="preview-flow-list" style={props.flowListStyle}>
            {props.flowFiles.map((file) => (
              <article
                class={`preview-flow-item ${file.id === props.file.id ? 'current' : ''}`}
                data-file-id={file.id}
                key={file.id}
                ref={(element) => { props.flowItemRefs.current[file.id] = element }}
              >
                <PreviewContent file={file} loadingProgress={props.loadingProgressByFileId[file.id]} {...loadProps(file)} expanded />
              </article>
            ))}
          </div>
        ) : (
          <PreviewContent file={props.file} loadingProgress={props.loadingProgress} {...loadProps(props.file)} expanded imageStyle={props.imageStyle} zoomable={props.canZoom} onSaveText={props.onSaveText} onSendFileToApp={props.onSendFileToApp} />
        )}
      </div>
      {props.flowEnabled ? null : <button class="preview-nav next" onClick={props.onNext} disabled={!props.canNavigate} title="Next file"><ChevronRight size={26} /></button>}
    </section>
  )
}
