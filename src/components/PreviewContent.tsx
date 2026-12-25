import { CloudOff, FileText, RefreshCw, Settings } from 'lucide-preact'
import { fileContentFailureMessage, type FileLoadFailure } from '../app/fileContentFailure.js'
import type { ProgressStatus } from '../app/appTypes.js'
import { isAudioFile, isImageFile, isInlinePreviewFile, isPdfFile, isVideoFile, isVrmFile } from '../app/appUtils.js'
import { formatBytes, type FileRecord } from '../storage/domain.js'
import type { HandoffApp } from '../storage/fileHandoff.js'
import { isTextLike } from '../util/format.js'
import { PdfPreview } from './preview/PdfPreview.js'
import { TextFilePreview } from './preview/TextFilePreview.js'
import { VrmPreview } from './preview/VrmPreview.js'
import { ProgressIndicator } from './ProgressIndicator.js'

export function PreviewContent(props: {
  file: FileRecord
  expanded?: boolean
  imageStyle?: Record<string, string | undefined>
  /** Whether a load can be attempted at all (a CID and key, or a cached body, are known). */
  canLoad: boolean
  loadFailure?: FileLoadFailure
  loadingProgress?: ProgressStatus
  zoomable?: boolean
  onSaveText?: (file: FileRecord, text: string) => Promise<void>
  onSendFileToApp?: (file: FileRecord, app: HandoffApp) => Promise<void>
  onRetryLoad: (file: FileRecord) => void
  onOpenNetworkSettings: () => void
}) {
  const isImage = isImageFile(props.file)
  const isVideo = isVideoFile(props.file)
  const isAudio = isAudioFile(props.file)
  const isPdf = isPdfFile(props.file)
  const isVrm = isVrmFile(props.file)
  const isText = !isPdf && !isVrm && isTextLike(props.file)
  const isInlinePreview = isInlinePreviewFile(props.file)
  const dataUrl = props.file.dataUrl
  const isLoading = !dataUrl && (Boolean(props.loadingProgress) || (props.canLoad && !props.loadFailure))

  return (
    <div class={`preview-frame ${props.expanded ? 'expanded' : ''}`}>
      {isLoading ? <BinaryPreview file={props.file} progress={props.loadingProgress ?? { label: 'Loading' }} message="Loading from mistlib..." /> : null}
      {dataUrl && isImage ? <img class={props.zoomable ? 'zoomable-preview-image' : ''} src={dataUrl} alt={props.file.name} style={props.imageStyle} /> : null}
      {dataUrl && isVideo ? <video src={dataUrl} controls /> : null}
      {dataUrl && isAudio ? <audio src={dataUrl} controls /> : null}
      {dataUrl && isPdf ? <PdfPreview file={props.file} dataUrl={dataUrl} expanded={props.expanded} onSendFileToApp={props.onSendFileToApp} /> : null}
      {dataUrl && isVrm ? <VrmPreview file={props.file} dataUrl={dataUrl} expanded={props.expanded} /> : null}
      {dataUrl && isText ? <TextFilePreview file={props.file} dataUrl={dataUrl} expanded={props.expanded} onSaveText={props.onSaveText} onSendFileToApp={props.onSendFileToApp} /> : null}
      {dataUrl && !isInlinePreview ? <BinaryPreview file={props.file} /> : null}
      {!dataUrl && !isLoading ? <LoadFailure file={props.file} failure={props.loadFailure} onRetry={props.onRetryLoad} onOpenNetworkSettings={props.onOpenNetworkSettings} /> : null}
    </div>
  )
}

function LoadFailure(props: { file: FileRecord; failure?: FileLoadFailure; onRetry: (file: FileRecord) => void; onOpenNetworkSettings: () => void }) {
  const message = fileContentFailureMessage(props.failure)
  return (
    <div class="folder-fetch-state preview-load-failure" role="status">
      <CloudOff size={28} />
      <strong>{message.title}</strong>
      <p>{message.body}</p>
      {message.hint ? <p>{message.hint}</p> : null}
      <div class="folder-fetch-actions">
        <button type="button" onClick={() => props.onRetry(props.file)}><RefreshCw size={15} />再試行</button>
        <button type="button" onClick={props.onOpenNetworkSettings}><Settings size={15} />ネットワーク設定</button>
      </div>
      {props.failure?.detail ? <details><summary>詳細</summary><code>{props.failure.detail}</code></details> : null}
    </div>
  )
}

function BinaryPreview(props: { file: FileRecord; progress?: ProgressStatus; message?: string }) {
  return (
    <div class="binary-preview">
      <FileText size={34} />
      <strong>{props.file.mimeType || 'application/octet-stream'}</strong>
      <span>{props.message ?? formatBytes(props.file.size)}</span>
      <ProgressIndicator className="binary-preview-progress" progress={props.progress} />
    </div>
  )
}
