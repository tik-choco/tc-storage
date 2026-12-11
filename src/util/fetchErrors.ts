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

/** User-facing text for a failed fetch. Retrieval/network failures are explained in plain
 * words (the technical message stays in the debug logs); other errors keep their message. */
export function userFacingFetchError(error: unknown, subject: string, fallback: string, options: { autoRetry?: boolean } = {}): string {
  if (!isRetrievalError(error)) return describeError(error, fallback)
  const next = options.autoRetry ? '接続できしだい自動的に再試行します' : 'ネットワーク接続を確認してから、もう一度お試しください'
  return `${subject}を取得できませんでした。ネットワークに未接続か、共有元の端末がオフラインの可能性があります。${next}`
}
