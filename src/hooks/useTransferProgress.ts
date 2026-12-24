import { useRef, useState } from 'preact/hooks'
import type { DownloadProgress, ProgressStatus } from '../app/appTypes.js'
import { makeFileLoadFailure, type FileLoadFailure } from '../app/fileContentFailure.js'
import type { FileRecord } from '../storage/domain.js'
import { withoutRecordKey } from '../app/appUtils.js'

type DownloadTarget = Pick<FileRecord, 'id' | 'name'>

export function useTransferProgress() {
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null)
  const [fileLoadProgress, setFileLoadProgress] = useState<Record<string, ProgressStatus>>({})
  const [fileLoadFailures, setFileLoadFailures] = useState<Record<string, FileLoadFailure>>({})
  const downloadRequestRef = useRef(0)

  function startDownloadProgress(file: DownloadTarget, cached: boolean): number {
    const requestId = downloadRequestRef.current + 1
    downloadRequestRef.current = requestId
    setDownloadProgress({ fileId: file.id, fileName: file.name, label: cached ? 'Preparing' : 'Loading' })
    return requestId
  }

  function updateDownloadProgress(file: DownloadTarget, percent: number, requestId: number, label = 'Preparing'): void {
    if (downloadRequestRef.current !== requestId) return
    setDownloadProgress((current) => (
      current?.fileId === file.id
        ? { ...current, label, percent: Math.max(current.percent ?? 0, Math.min(99, Math.round(percent))) }
        : current
    ))
  }

  function finishDownloadProgress(_file: DownloadTarget, requestId: number): void {
    if (downloadRequestRef.current !== requestId) return
    setDownloadProgress(null)
  }

  function failDownloadProgress(requestId: number): void {
    if (downloadRequestRef.current !== requestId) return
    window.setTimeout(() => {
      if (downloadRequestRef.current === requestId) setDownloadProgress(null)
    }, 900)
  }

  function startFileLoadProgress(file: FileRecord): string {
    setFileLoadFailures((current) => withoutRecordKey(current, file.id))
    setFileLoadProgress((current) => ({ ...current, [file.id]: { label: 'Loading' } }))
    return file.id
  }

  function finishFileLoadProgress(fileId: string): void {
    setFileLoadProgress((current) => withoutRecordKey(current, fileId))
  }

  // Cleared at once: a delayed clear could remove the progress of a retry started meanwhile.
  function failFileLoadProgress(fileId: string, error?: unknown): void {
    setFileLoadProgress((current) => withoutRecordKey(current, fileId))
    setFileLoadFailures((current) => ({ ...current, [fileId]: makeFileLoadFailure(error) }))
  }

  return {
    downloadProgress,
    failDownloadProgress,
    failFileLoadProgress,
    fileLoadFailures,
    fileLoadProgress,
    finishDownloadProgress,
    finishFileLoadProgress,
    startDownloadProgress,
    startFileLoadProgress,
    updateDownloadProgress,
  }
}
