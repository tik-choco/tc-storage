import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileContentFailureMessage, makeFileLoadFailure } from '../src/app/fileContentFailure.js'

test('an unreachable body gives a next step and keeps the technical cause as detail', () => {
  const failure = makeFileLoadFailure(new Error('storage_get file retrieval failed: No reachable peers on the queried discovery paths'))
  assert.equal(failure.unreachable, true)
  assert.match(failure.detail, /No reachable peers/)
  const message = fileContentFailureMessage(failure)
  assert.match(message.body, /再試行/)
  assert.doesNotMatch(message.title + message.body + message.hint, /storage_get|peers|失われました/)
})

test('other failures and files without a CID or key are not blamed on the connection', () => {
  const checksum = fileContentFailureMessage(makeFileLoadFailure(new Error('File checksum mismatch')))
  const nothingToLoad = fileContentFailureMessage()
  assert.doesNotMatch(checksum.body + nothingToLoad.body, /接続できませんでした/)
  assert.notEqual(checksum.title, nothingToLoad.title)
})
