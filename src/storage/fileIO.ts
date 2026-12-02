import { sha256Hex } from '../crypto/crypto.js'
import { bytesToBase64 } from '../crypto/cryptoEncoding.js'
import { dataUrlToBytes } from '../util/zip.js'
import { makeFileFromDataUrl, type FileRecord } from './domain.js'

export async function readBrowserFile(file: File, folderId: string, now: string, nodeId: string): Promise<FileRecord> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const checksum = await sha256Hex(bytes)
  const dataUrl = bytesToDataUrl(bytes, file.type || 'application/octet-stream')
  return makeFileFromDataUrl({
    folderId,
    name: file.name,
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
    dataUrl,
    checksum,
    now,
    nodeId,
  })
}

// Long enough for the browser to start reading the blob; revoking immediately can cancel the download.
const objectUrlRevokeDelayMs = 60_000

export function downloadFile(file: FileRecord): void {
  if (!file.dataUrl) throw new Error(`${file.name} の本文がローカルにありません`)
  // Navigating an <a download> to a large data: URL fails in Chromium (~2MB URL cap), so always go through a Blob.
  const mimeType = file.mimeType || 'application/octet-stream'
  const bytes = dataUrlToBytes(file.dataUrl)
  downloadBlob(new Blob([bytes as BlobPart], { type: mimeType }), file.name)
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.rel = 'noopener'
  link.style.display = 'none'
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), objectUrlRevokeDelayMs)
  }
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`
}
