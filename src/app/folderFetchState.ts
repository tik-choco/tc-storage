import type { Notice, PendingShare, ShareImportProgress } from './appTypes.js'
import { pendingShareKey } from './appTypes.js'
import { isShareImportActive } from './shareImportProgress.js'

// Pure helpers that tell an empty-but-not-yet-fetched folder apart from a really empty one.
// Kept free of Preact/DOM so they stay unit-testable.

export type FolderFetchStatus = 'loading' | 'failed' | 'waiting'

export type FolderFetchState = {
  status: FolderFetchStatus
  /** No peers are connected at all (the status bar shows "0 peers"). */
  offline: boolean
  /** A shared bundle (cid) is known, so a manual retry can start a fetch. */
  canRetry: boolean
}

/** Returns a fetch state only while the open folder shows nothing and still has shared data
 * that has not arrived (a pending folder share for it, or an import in progress). */
export function deriveFolderFetchState(options: {
  folderId: string | null
  hasVisibleItems: boolean
  pendingShares: PendingShare[]
  shareImportProgress: Record<string, ShareImportProgress>
  peerCount: number
}): FolderFetchState | null {
  const { folderId } = options
  if (!folderId || options.hasVisibleItems) return null
  const shares = options.pendingShares.filter((share) => share.type === 'folder-share' && share.folderId === folderId)
  const progress = [
    ...shares.map((share) => options.shareImportProgress[pendingShareKey(share)]),
    ...Object.values(options.shareImportProgress).filter((entry) => entry.folderId === folderId),
  ].filter((entry): entry is ShareImportProgress => Boolean(entry))
  if (shares.length === 0 && progress.length === 0) return null
  const status: FolderFetchStatus = progress.some(isShareImportActive) ? 'loading' : progress.some((entry) => entry.phase === 'failed') ? 'failed' : 'waiting'
  return { status, offline: options.peerCount === 0, canRetry: shares.some((share) => Boolean(share.cid)) }
}

export function folderFetchMessage(state: FolderFetchState): { title: string; body: string } {
  if (state.status === 'loading') return { title: 'フォルダーの内容を取得しています…', body: '共有元に接続してデータを取得しています。しばらくお待ちください。' }
  if (state.offline) return {
    title: 'このフォルダーの内容はまだ取得できていません',
    body: 'ネットワークに接続されていないため（0 peers）、共有元から内容を受け取れません。空のフォルダーとは限りません。ネットワーク設定を確認し、接続後に再試行してください。',
  }
  if (state.status === 'failed') return {
    title: '共有元から内容を取得できませんでした',
    body: '共有元の端末がオフラインの可能性があります。空のフォルダーとは限りません。しばらくしてから再試行してください。',
  }
  return {
    title: 'このフォルダーの内容はまだ取得できていません',
    body: '共有元からの共有データを待っています。共有元がオンラインになると自動的に取得します。',
  }
}

/** Errors describe the place the user just left; drop them when navigating elsewhere. */
export function clearStaleErrorNotice(notice: Notice): Notice {
  return notice.tone === 'error' ? { tone: 'info', text: '' } : notice
}
