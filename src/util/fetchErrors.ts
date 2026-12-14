import type { Notice } from '../app/appTypes.js'
import { describeError } from './errors.js'

// mistlib retrieval/network failures carry developer-oriented messages such as
// `storage_get folder retrieval failed: ...`. They usually mean "not reachable right now"
// (offline, 0 peers, the sender is not online), not that the data is gone.
const retrievalErrorPatterns = [
  /storage_get/i,
  /retrieval failed/i,
  /network error/i,
  /block not found/i,
  /failed to fetch/i,
  /timed? ?out/i,
  /mistlibランタイムを初期化できませんでした/,
]

export function isRetrievalError(error: unknown): boolean {
  const message = describeError(error, '')
  return Boolean(message) && retrievalErrorPatterns.some((pattern) => pattern.test(message))
}

type FetchErrorOptions = {
  autoRetry?: boolean
  /** How to retry, for operations without a retry control of their own. */
  retryHint?: string
}

/** User-facing text for a failed fetch. Retrieval/network failures are explained in plain
 * words (`fetchErrorNotice` keeps the technical message as `detail`); other errors keep their message. */
export function userFacingFetchError(error: unknown, subject: string, fallback: string, options: FetchErrorOptions = {}): string {
  if (!isRetrievalError(error)) return describeError(error, fallback)
  const next = options.autoRetry ? '接続できしだい自動的に再試行します' : `設定の「接続状況」を確認してから、${options.retryHint ?? 'もう一度お試しください'}`
  return `${subject}を取得できませんでした。ネットワークに未接続か、共有元の端末がオフラインの可能性があります。${next}`
}

/** Error notice for a failed fetch: plain guidance in `text`, the technical cause in `detail`. */
export function fetchErrorNotice(error: unknown, subject: string, fallback: string, options: FetchErrorOptions = {}): Notice {
  return { tone: 'error', text: userFacingFetchError(error, subject, fallback, options), detail: describeError(error, fallback) }
}
