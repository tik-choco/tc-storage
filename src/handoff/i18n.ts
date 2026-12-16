const en = {
  send: 'Send by QR', from: 'From', receive: 'Receive', device: 'Send device files', chooseFiles: 'Choose files (not imported)',
  info: 'Direct, one-time transfer. Keep both devices open. Nothing is added to TC Storage.',
  guestTitle: 'TC Storage Receive files',
  guestDone: 'The files are ready. Temporary transfer data on this page has been erased.',
  guestClosed: 'The transfer has ended. You can close this tab.',
  tabClose: 'You can close this tab now.', openApp: 'Open TC Storage',
  scan: 'Scan QR', stopScan: 'Stop camera', paste: 'Paste handoff link', connect: 'Connect',
  qrHint: 'Scan this QR with the other device’s camera, or copy and open the one-time link on that device.',
  qrUnavailable: 'QR unavailable', qrUnavailableHint: 'Copy and open the one-time link instead.',
  link: 'One-time link', copy: 'Copy', copied: 'Copied', accept: 'Receive', cancel: 'Cancel', close: 'Close',
  cancelConfirm: 'Cancel this transfer?', details: 'Details', saveMethod: 'Save method',
  picker: 'Save directly to disk', opfs: 'Temporary file, then download', memory: 'Memory download (200 MiB maximum)',
  limited: 'This save option is limited to 200 MiB. Choose disk storage or send fewer files.',
  browserWarning: 'Allow multiple downloads if prompted. Your browser handles the final download.',
  downloaded: 'Your browser handles file downloads. Check its downloads list for the saved files.',
  discardSaves: 'Close and discard the remaining files that are ready to save?',
  cleanupError: 'Could not remove temporary transfer data. Cleanup will be retried on a later visit.',
  preparing: 'Preparing files…', connecting: 'Connecting…', waiting: 'Waiting for the other device…',
  confirmSend: 'The other device is connected. Waiting for acceptance…', confirmReceive: 'Files are ready to receive',
  choosing: 'Choosing save location…', sending: 'Sending…', receiving: 'Receiving…', reconnecting: 'Connection lost. Keep both pages open; the transfer will resume where it stopped…', verifying: 'Verifying and finishing…',
  done: 'Transfer complete', doneReceive: 'Files received', doneSend: 'Files sent',
  cancelled: 'Transfer cancelled.', failed: 'Transfer failed.', expired: 'Link expired',
  remaining: 'Time left', newQr: 'Create a new QR', connected: 'Other device connected',
  fileCount: (count: number) => count === 1 ? '1 file' : count + ' files',
  eta: 'Estimated time left', calculating: 'Calculating…', currentFile: 'Current file', completed: 'Completed', checking: 'Checking available storage…',
  invalid: 'This handoff link is invalid. Ask the sender for a new QR code or link.',
  expiredHint: 'This link has expired. Use a fresh QR code or link.',
  cameraError: 'Camera unavailable. Allow camera access or paste the link instead.',
  peerError: 'The other device disconnected. Ask the sender for a new QR code and try again.',
  timeoutError: 'The connection timed out. Keep both pages open, check your connection and try again.',
  checksumError: 'File verification failed. Try sending the files again.',
  diskError: 'Could not save the files. Check free space and permissions, or choose another save method.',
  sizeError: 'Too many files or the transfer is too large. Send up to 128 files at a time. Files already in TC Storage are limited to 1 GiB per transfer.',
  identityError: 'Could not prepare the connection. Open a fresh link or try a newer browser.',
  genericError: 'Something went wrong. Check your connection and try a new QR code or link.',
}
const ja: typeof en = {
  send: 'QRで渡す', from: '送信元', receive: '受け取る', device: '端末のファイルを渡す', chooseFiles: 'ファイルを選ぶ（取り込み不要）',
  info: '一度限りの直接転送です。両方の端末でページを開いたままにしてください。TC Storageには保存されません。',
  guestTitle: 'TC Storage ファイルの受け取り',
  guestDone: 'ファイルの受け取りが完了し、このページの一時データは消去されました。',
  guestClosed: '転送は終了しました。このタブを閉じてかまいません。',
  tabClose: 'このタブを閉じてかまいません。', openApp: 'TC Storageを開く',
  scan: 'QRを読み取る', stopScan: 'カメラを停止', paste: '受け渡しリンクを貼り付け', connect: '接続',
  qrHint: '相手の端末のカメラで読み取るか、一度限りのリンクをコピーして相手の端末で開いてください。',
  qrUnavailable: 'QRを表示できません', qrUnavailableHint: '代わりに一度限りのリンクをコピーして開いてください。',
  link: '一度限りのリンク', copy: 'コピー', copied: 'コピーしました', accept: '受け取る', cancel: 'キャンセル', close: '閉じる',
  cancelConfirm: '転送を中止しますか？', details: '詳細', saveMethod: '保存方法',
  picker: 'ディスクに直接保存', opfs: '一時ファイル経由でダウンロード', memory: 'メモリからダウンロード（最大200 MiB）',
  limited: 'この保存方法は200 MiBまでです。ディスク保存を選ぶか、ファイルを分けて送ってください。',
  browserWarning: '複数ファイルのダウンロードが求められた場合は許可してください。最終保存はブラウザーが行います。',
  downloaded: 'ダウンロードはブラウザーが行います。ブラウザーのダウンロード一覧で保存先を確認してください。',
  discardSaves: 'まだ端末に保存していないファイルを破棄して閉じますか？',
  cleanupError: '転送の一時データを削除できませんでした。次回以降の起動時に削除を試みます。',
  preparing: 'ファイルを準備中…', connecting: '接続中…', waiting: '相手の端末を待っています…',
  confirmSend: '相手が接続しました。受け取りを待っています…', confirmReceive: 'ファイルを受け取る準備ができました',
  choosing: '保存場所を選択中…', sending: '送信中…', receiving: '受信中…', reconnecting: '接続が切れました。両方のページを開いたままにすると、続きから再開します…', verifying: '検証して完了処理中…',
  done: '転送が完了しました', doneReceive: '受け取りが完了しました', doneSend: '送信が完了しました',
  cancelled: '転送をキャンセルしました。', failed: '転送に失敗しました。', expired: '期限切れ',
  remaining: '残り', newQr: '新しいQRを作る', connected: '相手が接続しました',
  fileCount: count => count + ' ファイル',
  eta: '残り時間の目安', calculating: '計算中…', currentFile: '転送中のファイル', completed: '完了', checking: '利用できる保存方法を確認中…',
  invalid: '受け渡しリンクが無効です。相手に新しいQRまたはリンクを作ってもらってください。',
  expiredHint: 'リンクの期限が切れました。新しいQRまたはリンクを使ってください。',
  cameraError: 'カメラを利用できません。カメラを許可するか、リンクを貼り付けてください。',
  peerError: '相手のアプリが閉じられました。もう一度QRを作ってもらってください。',
  timeoutError: '接続がタイムアウトしました。両方のページを開いたまま、通信環境を確認して再試行してください。',
  checksumError: 'ファイルの検証に失敗しました。もう一度ファイルを送ってください。',
  diskError: 'ファイルを保存できませんでした。空き容量やアクセス権を確認するか、別の保存方法を選んでください。',
  sizeError: 'ファイル数または容量が上限を超えています。一度に送れるのは128ファイルまでです。TC Storageに保存済みのファイルは合計1 GiBまでです。',
  identityError: '接続の準備ができませんでした。新しいリンクを開くか、新しいブラウザーで試してください。',
  genericError: '問題が発生しました。通信環境を確認し、新しいQRまたはリンクで再試行してください。',
}
// Locale is browser-only: do not import the vault package or read saved settings.
export const handoffText = (locale = globalThis.navigator?.language ?? 'en') => locale.toLowerCase().startsWith('ja') ? ja : en

export function handoffError(error: unknown, t = handoffText()): string {
  const raw = error instanceof Error ? error.message : String(error)
  console.debug('Quick handoff:', raw)
  if (/expired/i.test(raw)) return t.expiredHint
  if (/invalid handoff|invalid url|invalid json|unexpected token|unexpected end|JSON position/i.test(raw)) return t.invalid
  if (/peer disconnected|transport closed/i.test(raw)) return t.peerError
  if (/200 MiB/i.test(raw)) return t.limited
  if (/identity|Ed25519|初期化/i.test(raw)) return t.identityError
  if (/disk write|OPFS|quota|permission|notallowed|notreadable|writable/i.test(raw)) return t.diskError
  if (/timed out|timeout/i.test(raw)) return t.timeoutError
  if (/checksum|verification|source size changed/i.test(raw)) return t.checksumError
  if (/1 GiB|128 files|file list|too large|size limit/i.test(raw)) return t.sizeError
  if (/camera/i.test(raw)) return t.cameraError
  return t.genericError
}
