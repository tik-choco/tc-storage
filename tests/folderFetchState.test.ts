import assert from 'node:assert/strict'
import { test } from 'node:test'
import { pendingShareKey, type PendingShare } from '../src/app/appTypes.js'
import { clearStaleErrorNotice, deriveFolderFetchState, folderFetchMessage } from '../src/app/folderFetchState.js'
import { makeShareImportProgress } from '../src/app/shareImportProgress.js'
import { isRetrievalError, userFacingFetchError } from '../src/util/fetchErrors.js'

function folderShare(overrides: Partial<PendingShare> = {}): PendingShare {
  return {
    type: 'folder-share',
    from: 'peer-a',
    roomId: 'room-a',
    sentAt: '2026-12-01T00:00:00.000Z',
    receivedAt: '2026-12-01T00:00:01.000Z',
    clock: 1,
    cid: 'cid-dummy-folder',
    folderId: 'folder-a',
    folderName: 'Dummy folder',
    ...overrides,
  }
}

const base = { folderId: 'folder-a', hasVisibleItems: false, pendingShares: [] as PendingShare[], shareImportProgress: {}, peerCount: 0 }

test('a local empty folder without pending shared data is reported as really empty', () => {
  assert.equal(deriveFolderFetchState(base), null)
  assert.equal(deriveFolderFetchState({ ...base, folderId: null, pendingShares: [folderShare()] }), null)
  assert.equal(deriveFolderFetchState({ ...base, pendingShares: [folderShare({ folderId: 'folder-other' })] }), null)
})

test('a folder with visible items never shows the fetch state', () => {
  assert.equal(deriveFolderFetchState({ ...base, hasVisibleItems: true, pendingShares: [folderShare()] }), null)
})

test('pending shared data while offline is "waiting", offline and retryable', () => {
  assert.deepEqual(deriveFolderFetchState({ ...base, pendingShares: [folderShare()] }), { status: 'waiting', offline: true, canRetry: true })
})

test('a failed fetch and an in-flight fetch are distinguished', () => {
  const share = folderShare()
  const failed = deriveFolderFetchState({ ...base, peerCount: 2, pendingShares: [share], shareImportProgress: { [pendingShareKey(share)]: makeShareImportProgress('failed') } })
  assert.deepEqual(failed, { status: 'failed', offline: false, canRetry: true })
  const loading = deriveFolderFetchState({ ...base, pendingShares: [share], shareImportProgress: { [pendingShareKey(share)]: makeShareImportProgress('fetching') } })
  assert.equal(loading?.status, 'loading')
  const materializing = deriveFolderFetchState({ ...base, shareImportProgress: { other: makeShareImportProgress('materializing', { folderId: 'folder-a' }) } })
  assert.equal(materializing?.status, 'loading')
})

test('an approved share without a published cid cannot be retried manually', () => {
  assert.equal(deriveFolderFetchState({ ...base, pendingShares: [folderShare({ cid: undefined })] })?.canRetry, false)
})

test('fetch messages explain that the folder is not necessarily empty', () => {
  const offline = folderFetchMessage({ status: 'failed', offline: true, canRetry: true })
  assert.match(offline.body, /0 peers/)
  assert.match(offline.body, /空のフォルダーとは限りません/)
  assert.doesNotMatch(offline.body + offline.title, /storage_get/)
  assert.match(folderFetchMessage({ status: 'failed', offline: false, canRetry: true }).title, /取得できませんでした/)
  assert.match(folderFetchMessage({ status: 'loading', offline: false, canRetry: true }).title, /取得しています/)
})

test('navigation clears a stale error notice but keeps other notices', () => {
  assert.deepEqual(clearStaleErrorNotice({ tone: 'error', text: 'storage_get folder retrieval failed: x' }), { tone: 'info', text: '' })
  const info = { tone: 'info' as const, text: '共有データを待機中です' }
  assert.equal(clearStaleErrorNotice(info), info)
})

test('retrieval errors are rewritten into user-facing text without developer details', () => {
  const error = new Error('storage_get folder retrieval failed: Network error: no peers')
  assert.equal(isRetrievalError(error), true)
  const text = userFacingFetchError(error, 'フォルダー', 'fallback')
  assert.match(text, /^フォルダーを取得できませんでした/)
  assert.match(text, /オフライン/)
  assert.doesNotMatch(text, /storage_get|retrieval failed/)
  assert.match(userFacingFetchError(error, 'フォルダー', 'fallback', { autoRetry: true }), /自動的に再試行/)
})

test('non-retrieval errors keep their own message', () => {
  assert.equal(isRetrievalError(new Error('保存データを復号できませんでした (folder): bad key')), false)
  assert.equal(userFacingFetchError(new Error('保存データを復号できませんでした (folder): bad key'), 'フォルダー', 'fallback'), '保存データを復号できませんでした (folder): bad key')
  assert.equal(userFacingFetchError(undefined, 'フォルダー', 'fallback'), 'fallback')
})
