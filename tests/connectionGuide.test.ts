import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectionDiagnostics, connectionGuide } from '../src/app/connectionGuide.js'
import { initialNetworkState } from '../src/p2p/p2pSupport.js'
import { fetchErrorNotice } from '../src/util/fetchErrors.js'

const technical = 'storage_get folder retrieval failed: Network error: dummy'

test('each unconnected state tells the user what to do next', () => {
  assert.match(connectionGuide({ mode: 'idle', peers: [] }, false).body, /Auto connect/)
  assert.equal(connectionGuide({ mode: 'connecting', peers: [] }, true).tone, 'pending')
  assert.match(connectionGuide({ mode: 'mistlib', peers: [] }, true).body, /共有元や同期先の端末でも/)
  for (const mode of ['offline', 'local-gossip'] as const) assert.match(connectionGuide({ mode, peers: [] }, true).body, /インターネット接続を確認/)
  assert.equal(connectionGuide({ mode: 'mistlib', peers: ['peer-a'] }, true).tone, 'ok')
})

test('a fetch failure keeps the technical cause out of the text but available as detail', () => {
  const notice = fetchErrorNotice(new Error(technical), 'フォルダー', 'fallback')
  assert.equal(notice.tone, 'error')
  assert.doesNotMatch(notice.text, /storage_get|Network error/)
  assert.equal(notice.detail, technical)
  assert.match(notice.text, /「接続状況」を確認してから、もう一度お試しください$/)
  assert.match(fetchErrorNotice(new Error(technical), 'フォルダー', 'fallback', { retryHint: 'ページを再読み込みしてください' }).text, /ページを再読み込みしてください$/)
})

test('diagnostics list the last event and the last fetch failure', () => {
  const state = { ...initialNetworkState, mode: 'offline' as const, lastEvent: 'mistlib未接続: dummy' }
  assert.equal(connectionDiagnostics(state, null).some((row) => row.label === '最後の取得エラー'), false)
  const values = connectionDiagnostics(state, { at: '12:00:00', detail: technical }).map((row) => row.value).join('\n')
  assert.match(values, /mistlib未接続: dummy/)
  assert.match(values, /storage_get folder retrieval failed/)
})
