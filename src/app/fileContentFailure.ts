import { describeError, RemoteContentError } from '../util/errors.js'
import { isRetrievalError } from '../util/fetchErrors.js'

// Pure helpers for a preview whose body could not be loaded. The file list lives in
// localStorage and bodies live in OPFS, so a listed file can lose its body on this device.

/** A failed body load. `remote` explains contents that are still stored on another device.
 * `detail` is the technical cause; `unreachable` means no local copy and no peer answered. */
export type FileLoadFailure = { unreachable: boolean; detail: string; remote?: string }

export function makeFileLoadFailure(error: unknown): FileLoadFailure {
  if (error instanceof RemoteContentError) return { unreachable: false, detail: '', remote: error.message }
  return { unreachable: isRetrievalError(error), detail: describeError(error, '') }
}

/** No failure means nothing was tried: this device has no CID or no key for the file. */
export function fileContentFailureMessage(failure?: FileLoadFailure): { title: string; body: string; hint: string } {
  const hint = '元のファイルや控えがあれば、アップロードし直せます。TC Noteなどから取り込んだファイルは、元のアプリで開けるかも確認してください。確認が済むまで、ブラウザーのサイトデータは削除しないでください。'
  // Nothing is lost here, so do not suggest looking for a copy.
  if (failure?.remote) return { title: 'まだこの端末にありません', body: failure.remote, hint: '' }
  if (failure?.unreachable) return {
    title: '本文を読み込めませんでした',
    body: '本文がこの端末に見つからず、本文を持つほかの端末にも接続できませんでした。一覧の情報は残っています。本文を保存した端末や共有相手の端末でTC Storageを開き、接続してから再試行してください。',
    hint,
  }
  if (failure) return {
    title: '本文を読み込めませんでした',
    body: '本文の取得中または確認中に問題が起きました。一覧の情報は残っています。再試行しても直らないときは、下の詳細を確認してください。',
    hint,
  }
  return {
    title: 'この端末には本文がありません',
    body: '本文の保存先または復号キーの情報が、この端末にありません。一覧の情報は残っています。',
    hint,
  }
}
