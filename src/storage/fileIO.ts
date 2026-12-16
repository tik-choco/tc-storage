import { sha256Hex } from '../crypto/crypto.js'
import { bytesToBase64 } from '../crypto/cryptoEncoding.js'
import { dataUrlToBytes } from '../util/zip.js'
import { makeFileFromDataUrl, type FileRecord } from './domain.js'

/**
 * Files kept in TC Storage are Base64 inside encrypted, again Base64-encoded JSON (16/9 of
 * the size). Past roughly 300 MiB that exceeds the 2^29-24 character string limit of
 * Chromium, so such a file could never be saved or opened there. Larger files go through
 * the chunked direct transfer instead (src/handoff).
 */
export const MAX_STORED_FILE_BYTES = 280 * 1024 ** 2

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

export type SaveResult =
  | { status: 'saved' | 'cancelled' }
  | { status: 'needs-tap'; request: DeviceSaveRequest }

export interface DeviceSaveRequest {
  fileName: string
  // Call directly from a trusted click, without awaiting anything first.
  save: () => Promise<SaveResult>
}

export interface DeviceSaveBatch {
  requests: DeviceSaveRequest[]
  // For disk-backed handoff files, release only after every request is resolved/dismissed.
  release?: () => Promise<void>
}

export function isIOSDevice(device: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>): boolean {
  return /iPhone|iPad|iPod/i.test(device.userAgent) || (device.platform === 'MacIntel' && device.maxTouchPoints > 1)
}

export function chooseSaveMethod(ios: boolean, hasShare: boolean, canShareFiles: boolean): 'share' | 'download' {
  return ios && hasShare && canShareFiles ? 'share' : 'download'
}

export function inferSaveMimeType(fileName: string, mimeType = ''): string {
  if (mimeType && mimeType !== 'application/octet-stream') return mimeType
  const extension = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : ''
  const types: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', svg: 'image/svg+xml',
    bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
    mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
    pdf: 'application/pdf', zip: 'application/zip', txt: 'text/plain', md: 'text/markdown',
    csv: 'text/csv', json: 'application/json',
  }
  return Object.prototype.hasOwnProperty.call(types, extension) ? types[extension] : 'application/octet-stream'
}

export function downloadFile(file: FileRecord): Promise<SaveResult> {
  if (!file.dataUrl) throw new Error(`${file.name} の本文がローカルにありません`)
  // Navigating an <a download> to a large data: URL fails in Chromium (~2MB URL cap), so always go through a Blob.
  const mimeType = file.mimeType || 'application/octet-stream'
  const bytes = dataUrlToBytes(file.dataUrl)
  return saveBlob(new Blob([bytes as BlobPart], { type: mimeType }), file.name)
}

export async function saveBlob(blob: Blob, fileName: string, options: { mimeType?: string; deferShare?: boolean } = {}): Promise<SaveResult> {
  const device = globalThis.navigator
  const ios = device && isIOSDevice(device)
  const hasShare = typeof device?.share === 'function'
  if (ios && hasShare && typeof device.canShare === 'function' && typeof File === 'function') {
    const file = new File([blob], fileName, { type: inferSaveMimeType(fileName, options.mimeType ?? blob.type) })
    const data = { files: [file] }
    let canShareFiles = false
    try { canShareFiles = device.canShare(data) } catch { /* Unsupported file shares use the download path. */ }
    if (chooseSaveMethod(ios, hasShare, canShareFiles) === 'share') {
      const request: DeviceSaveRequest = {
        fileName,
        async save() {
          try {
            // No asynchronous work before share(): iOS requires transient user activation.
            await device.share(data)
            return { status: 'saved' }
          } catch (error) {
            const name = (error as { name?: string } | null)?.name
            if (name === 'AbortError') return { status: 'cancelled' }
            if (name === 'NotAllowedError') return { status: 'needs-tap', request }
            throw error
          }
        },
      }
      // Network handoff must finish verification without waiting for a native share sheet.
      return options.deferShare ? { status: 'needs-tap', request } : request.save()
    }
  }
  downloadBlob(blob, fileName)
  return { status: 'saved' }
}

function downloadBlob(blob: Blob, fileName: string): void {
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
