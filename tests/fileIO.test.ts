import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { chooseSaveMethod, inferSaveMimeType, isIOSDevice, saveBlob, type DeviceSaveBatch } from '../src/storage/fileIO.js'
import { createFileContentActions } from '../src/app/appFileContentActions.js'
import type { Notice } from '../src/app/appTypes.js'
import { createInitialSnapshot, makeFileFromDataUrl, makeFolder, stripFileContent } from '../src/storage/domain.js'

const iPhone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 }
const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 }

function stubGlobal(t: TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous)
    else Reflect.deleteProperty(globalThis, key)
  })
}

test('detects iOS and iPadOS desktop UA without treating macOS or Android as iOS', () => {
  assert.equal(isIOSDevice(iPhone), true)
  assert.equal(isIOSDevice({ ...iPhone, userAgent: 'iPad' }), true)
  assert.equal(isIOSDevice({ ...iPhone, userAgent: 'iPod' }), true)
  assert.equal(isIOSDevice({ ...mac, maxTouchPoints: 5 }), true)
  assert.equal(isIOSDevice(mac), false)
  assert.equal(isIOSDevice({ userAgent: 'Android', platform: 'Linux armv8l', maxTouchPoints: 5 }), false)
  assert.equal(isIOSDevice({ userAgent: 'Windows NT', platform: 'Win32', maxTouchPoints: 10 }), false)
})

test('requires iOS, share support and file sharing support to choose share', () => {
  assert.equal(chooseSaveMethod(true, true, true), 'share')
  assert.equal(chooseSaveMethod(true, true, false), 'download')
  assert.equal(chooseSaveMethod(true, false, true), 'download')
  assert.equal(chooseSaveMethod(false, true, true), 'download')
})

test('infers common file MIME types case-insensitively and respects explicit types', () => {
  assert.equal(inferSaveMimeType('photo.JPG'), 'image/jpeg')
  assert.equal(inferSaveMimeType('photo.HEIC', 'application/octet-stream'), 'image/heic')
  assert.equal(inferSaveMimeType('album.zip'), 'application/zip')
  assert.equal(inferSaveMimeType('report.pdf'), 'application/pdf')
  assert.equal(inferSaveMimeType('unknown.xyz'), 'application/octet-stream')
  assert.equal(inferSaveMimeType('png'), 'application/octet-stream')
  assert.equal(inferSaveMimeType('test.constructor'), 'application/octet-stream')
  assert.equal(inferSaveMimeType('document.jpg', 'text/plain'), 'text/plain')
})

test('shares an iOS File with the expected name, MIME and bytes', async t => {
  let shared: File | undefined
  stubGlobal(t, 'navigator', {
    ...iPhone,
    canShare: (data: ShareData) => {
      assert.equal(data.files?.[0].type, 'image/png')
      return true
    },
    share: async (data: ShareData) => { shared = data.files?.[0] },
  })
  const saving = saveBlob(new Blob(['hello']), 'photo.PNG')
  // The native API must be invoked in the current call stack.
  assert.equal(shared?.name, 'photo.PNG')
  assert.equal(shared?.type, 'image/png')
  assert.equal(await shared?.text(), 'hello')
  assert.deepEqual(await saving, { status: 'saved' })
})

test('iOS cancellation is not a save failure or a browser download', async t => {
  stubGlobal(t, 'navigator', {
    ...iPhone, canShare: () => true,
    share: async () => { throw new DOMException('Closed share sheet', 'AbortError') },
  })
  assert.deepEqual(await saveBlob(new Blob(['hello']), 'test.txt'), { status: 'cancelled' })
})

test('expired user activation returns a retry using the same prepared File synchronously', async t => {
  const shared: File[] = []
  stubGlobal(t, 'navigator', {
    ...iPhone, canShare: () => true,
    share: async (data: ShareData) => {
      shared.push(data.files![0])
      if (shared.length <= 2) throw new DOMException('No activation', 'NotAllowedError')
    },
  })
  const result = await saveBlob(new Blob(['hello']), 'test.txt')
  assert.equal(result.status, 'needs-tap')
  if (result.status !== 'needs-tap') throw new Error('expected prepared request')
  assert.equal(result.request.fileName, 'test.txt')
  const retry = result.request.save()
  assert.equal(shared.length, 2)
  assert.equal(shared[1], shared[0])
  assert.deepEqual(await retry, result)
  const final = result.request.save()
  assert.equal(shared.length, 3)
  assert.equal(shared[2], shared[0])
  assert.deepEqual(await final, { status: 'saved' })
})

test('handoff can explicitly defer sharing until the transfer is complete', async t => {
  const shared: File[] = []
  stubGlobal(t, 'navigator', {
    ...mac, maxTouchPoints: 5, canShare: () => true,
    share: async (data: ShareData) => { shared.push(data.files![0]) },
  })
  const result = await saveBlob(new Blob(['hello']), 'received.txt', { deferShare: true })
  assert.equal(result.status, 'needs-tap')
  assert.equal(shared.length, 0)
  if (result.status !== 'needs-tap') throw new Error('expected prepared request')
  const save = result.request.save()
  assert.equal(shared[0]?.name, 'received.txt')
  assert.deepEqual(await save, { status: 'saved' })
})

test('unexpected share errors propagate to the caller', async t => {
  const error = new DOMException('Share failed', 'DataError')
  stubGlobal(t, 'navigator', { ...iPhone, canShare: () => true, share: async () => { throw error } })
  await assert.rejects(saveBlob(new Blob(['hello']), 'test.txt'), error)
})

test('desktop and unsupported iOS sharing preserve the anchor download and delayed URL cleanup', async t => {
  let clicks = 0, removes = 0
  const timers: { callback: () => void; delay: number }[] = []
  const anchor = { href: '', download: '', rel: '', style: { display: '' }, click: () => { clicks++ }, remove: () => { removes++ } }
  stubGlobal(t, 'document', { createElement: () => anchor, body: { appendChild: () => {} } })
  stubGlobal(t, 'window', { setTimeout: (callback: () => void, delay: number) => { timers.push({ callback, delay }) } })
  const cases = [
    { ...mac, canShare: () => { throw new Error('Desktop must not call canShare') }, share: () => assert.fail('desktop share') },
    { ...iPhone, canShare: () => false, share: () => assert.fail('unsupported file share') },
    { ...iPhone, canShare: () => { throw new Error('Unsupported') }, share: () => assert.fail('unsupported file share') },
    { ...iPhone, canShare: () => true },
    { ...iPhone, share: () => assert.fail('missing canShare') },
  ]
  stubGlobal(t, 'navigator', cases[0])
  for (const [index, device] of cases.entries()) {
    Object.defineProperty(globalThis, 'navigator', { value: device, configurable: true })
    assert.deepEqual(await saveBlob(new Blob(['hello']), 'test.txt'), { status: 'saved' })
    assert.equal(clicks, index + 1)
    assert.equal(removes, index + 1)
    assert.equal(anchor.download, 'test.txt')
    assert.match(anchor.href, /^blob:/)
    assert.equal(timers[index].delay, 60_000)
    assert.equal(await (await fetch(anchor.href)).text(), 'hello')
    timers[index].callback()
    await assert.rejects(fetch(anchor.href))
  }
})

for (const target of ['file', 'zip'] as const) {
  for (const outcome of ['saved', 'cancelled', 'needs-tap', 'failed'] as const) {
    test(`${target} download finishes preparation or reports a real failure (${outcome})`, async t => {
      const now = '2026-05-21T00:00:00.000Z'
      const folder = makeFolder({ id: 'folder', name: 'Folder', parentId: null, color: 'teal', roomId: 'tc-storage-main', now, nodeId: 'node-a' })
      const file = makeFileFromDataUrl({ id: 'file', folderId: folder.id, name: 'test.txt', mimeType: 'text/plain', size: 5,
        dataUrl: 'data:text/plain;base64,aGVsbG8=', checksum: '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824', now, nodeId: 'node-a' })
      const remote = { ...stripFileContent(file), lastCid: 'file-cid' }
      const snapshot = { ...createInitialSnapshot('node-a'), folders: [folder], files: [remote] }
      const notices: Notice[] = []
      const batches: DeviceSaveBatch[] = []
      const finished: number[] = [], failed: number[] = []
      const shared: File[] = []
      let loaded = false
      stubGlobal(t, 'navigator', {
        ...iPhone, canShare: () => true,
        share: async (data: ShareData) => {
          assert.equal(loaded, true)
          shared.push(data.files![0])
          if (outcome === 'cancelled') throw new DOMException('Closed share sheet', 'AbortError')
          if (outcome === 'needs-tap' && shared.length === 1) throw new DOMException('Activation expired', 'NotAllowedError')
          if (outcome === 'failed') throw new DOMException('Share failed', 'DataError')
        },
      })
      const actions = createFileContentActions({
        fileContentCacheRef: { current: {} }, fileContentLoadsRef: { current: {} }, fileShareKeysRef: { current: {} },
        folderKeysRef: { current: { [folder.id]: 'secret' } }, snapshotRef: { current: snapshot },
        settingsRef: { current: { roomId: 'tc-storage-main', nodeId: 'node-a', identity: null, autoConnect: false, profileName: 'Test', avatarUrl: '', avatarFileId: '' } },
        setFileContentCache: () => {}, setSnapshot: () => {},
        setNotice: notice => { if (typeof notice !== 'function') notices.push(notice) },
        startDownloadProgress: () => 42, finishDownloadProgress: (_file, request) => { finished.push(request) },
        failDownloadProgress: request => { failed.push(request) }, updateDownloadProgress: () => {},
        startFileLoadProgress: () => 'file', finishFileLoadProgress: () => {}, failFileLoadProgress: () => {},
        onDeviceSaveReady: batch => batches.push(batch),
        loadEncryptedFile: async () => {
          await Promise.resolve()
          loaded = true
          return { version: 1, exportedAt: now, originNode: 'node-b', folder, file: { ...file, lastCid: remote.lastCid } }
        },
      })
      if (target === 'file') await actions.downloadStoredFile(remote)
      else await actions.downloadFolderAsZip(folder)
      assert.equal(shared[0]?.name, target === 'file' ? 'test.txt' : 'Folder.zip')
      assert.equal(shared[0]?.type, target === 'file' ? 'text/plain' : 'application/zip')
      assert.deepEqual(finished, outcome === 'failed' ? [] : [42])
      assert.deepEqual(failed, outcome === 'failed' ? [42] : [])
      assert.equal(notices.some(notice => notice.tone === 'error'), outcome === 'failed')
      assert.equal(notices.some(notice => notice.tone === 'success'), target === 'zip' && outcome === 'saved')
      assert.equal(batches.length, outcome === 'needs-tap' ? 1 : 0)
      if (outcome === 'needs-tap') {
        const saving = batches[0].requests[0].save()
        assert.equal(shared.length, 2)
        assert.equal(shared[0], shared[1])
        assert.deepEqual(await saving, { status: 'saved' })
      }
    })
  }
}
