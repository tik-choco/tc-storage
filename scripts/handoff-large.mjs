// Real-browser check of the chunked direct transfer: select -> chunks over mistlib WebRTC
// -> sequential disk writes. Two separate browser processes; signaling stays inside this
// process (relay list and WebSocket are intercepted), so nothing leaves the machine.
//
//   npm run build
//   PLAYWRIGHT_CORE=/path/to/playwright-core node scripts/handoff-large.mjs
//
// SIZE_MB=1024  SAVE=picker|opfs  CUTS=0..n  BROWSER=chromium|firefox|webkit  DIST=dist
// RECEIVER_DIST=dir  another build on the receiving side (old and new versions together)
// CPU=6  slow down both Chromium pages like a phone
// Localhost has no latency. See docs/transfer-speed.md for measuring with a simulated network.
// MODE=handoff|upload   "upload" measures adding FILES files to a TC Storage folder instead.
// Synthetic data is written below TMPDIR and removed at the end.
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { open, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'

const env = process.env
const playwright = createRequire(import.meta.url)(env.PLAYWRIGHT_CORE ?? 'playwright-core')
const MiB = 1024 ** 2, BLOCK = 64 * MiB
const size = Number(env.SIZE_MB ?? 1024) * MiB + 123
const mode = env.MODE ?? 'handoff', save = env.SAVE ?? 'picker', cuts = Number(env.CUTS ?? 0), fileCount = Number(env.FILES ?? 1)
const kind = env.BROWSER ?? 'chromium', receiverKind = env.RECEIVER ?? kind
const dist = resolve(env.DIST ?? 'dist'), receiverDist = resolve(env.RECEIVER_DIST ?? dist)
const work = mkdtempSync(join(tmpdir(), 'handoff-large-'))
const delay = ms => new Promise(r => setTimeout(r, ms))
const log = (...values) => console.log(new Date().toISOString().slice(11, 19), ...values)

async function makeFile(path) {
  const file = await open(path, 'w'), whole = createHash('sha256'), blocks = []
  const seed = randomBytes(MiB)
  for (let offset = 0; offset < size; offset += BLOCK) {
    const block = createHash('sha256')
    for (let at = offset; at < Math.min(size, offset + BLOCK); at += MiB) {
      seed.writeBigUInt64LE(BigInt(at)) // Every MiB differs, so misplaced writes are detected.
      const bytes = seed.subarray(0, Math.min(MiB, size - at))
      whole.update(bytes); block.update(bytes); await file.write(bytes)
    }
    blocks.push(block.digest('hex'))
  }
  await file.close()
  return { path, whole: whole.digest('hex'), blocks }
}
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
const serve = async root => {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://x').pathname
    try {
      const body = await readFile(join(root, path === '/' ? 'index.html' : path))
      response.writeHead(200, { 'content-type': types[extname(path) || '.html'] ?? 'application/octet-stream' }).end(body)
    } catch { response.writeHead(404).end() }
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { server, origin: 'http://localhost:' + server.address().port }
}
const main = await serve(dist), other = receiverDist === dist ? main : await serve(receiverDist)
const origin = main.origin, servers = new Set([main.server, other.server])

// Minimal in-process Nostr relay shared by both browsers.
const subscriptions = new Map(), retained = []
const matches = (event, filters) => filters.some(f => (!f.kinds || f.kinds.includes(event.kind)) &&
  (!f.authors || f.authors.includes(event.pubkey)) && (!f.since || event.created_at >= f.since) &&
  Object.entries(f).filter(([k]) => k[0] === '#').every(([k, v]) => event.tags.some(t => t[0] === k.slice(1) && v.includes(t[1]))))
function relay(socket) {
  subscriptions.set(socket, new Map())
  const send = (to, value) => { try { to.send(JSON.stringify(value)) } catch { /* closed */ } }
  socket.onClose(() => subscriptions.delete(socket))
  socket.onMessage(raw => {
    const [type, id, ...filters] = JSON.parse(String(raw))
    if (type === 'REQ') {
      subscriptions.get(socket)?.set(id, filters)
      for (const event of retained) if (matches(event, filters)) send(socket, ['EVENT', id, event])
      send(socket, ['EOSE', id])
    } else if (type === 'CLOSE') subscriptions.get(socket)?.delete(id)
    else if (type === 'EVENT') {
      send(socket, ['OK', id.id, true, ''])
      if (id.kind < 20000 || id.kind >= 30000) retained.push(id)
      for (const [to, subs] of subscriptions) for (const [name, f] of subs) if (matches(id, f)) send(to, ['EVENT', name, id])
    }
  })
}

// Proportional set size of a whole browser process tree, in MiB (Linux only).
function treeMemory(marker) {
  const processes = new Map()
  for (const pid of readdirSync('/proc')) if (/^\d+$/.test(pid)) try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    processes.set(pid, { parent: stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1], command: readFileSync(`/proc/${pid}/cmdline`, 'utf8') })
  } catch { /* exited */ }
  const belongs = pid => { for (let p = processes.get(pid); p; p = processes.get(p.parent)) if (p.command.includes(marker)) return true; return false }
  let total = 0, renderer = 0
  for (const [pid, { command }] of processes) if (pid !== String(process.pid) && belongs(pid)) try {
    const kb = Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1]) / 1024
    total += kb
    if (/--type=renderer|-contentproc|WebKitWebProcess|WPEWebProcess/.test(command)) renderer = Math.max(renderer, kb)
  } catch { /* exited */ }
  return { total, renderer }
}
const pages = []
async function launch(name, type) {
  const profile = join(work, name)
  const context = await playwright[type].launchPersistentContext(profile, {
    headless: true, locale: 'en-US', acceptDownloads: true, downloadsPath: join(work, name + '-downloads'),
  })
  await context.route(url => url.origin !== origin && url.origin !== other.origin, route => route.request().url().endsWith('/relays.json')
    ? route.fulfill({ json: ['wss://relay.test.invalid'], headers: { 'access-control-allow-origin': '*' } }) : route.abort())
  await context.routeWebSocket(/.*/, relay)
  await context.addInitScript(picker => {
    try { localStorage.setItem('tc-storage-onboarding-done-v1', '1') } catch { /* opaque origin */ }
    const Native = window.RTCPeerConnection, live = window.__peers = []
    window.RTCPeerConnection = class extends Native { constructor(...args) { super(...args); live.push(this) } }
    // The native picker cannot be driven headlessly; a real disk-backed file handle replaces it.
    if (picker) window.showSaveFilePicker = async () => (await navigator.storage.getDirectory()).getFileHandle('picked.bin', { create: true })
    else { delete window.showSaveFilePicker; delete window.showDirectoryPicker }
  }, save === 'picker')
  const page = context.pages()[0] ?? await context.newPage()
  if (env.CPU && type === 'chromium') await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: Number(env.CPU) })
  page.on('pageerror', error => log(name, 'page error:', error.message))
  if (env.DEBUG) page.on('console', message => log(name, message.text().slice(0, 300)))
  const entry = { name, context, page, marker: profile, base: 0, peak: { total: 0, renderer: 0 } }
  pages.push(entry)
  return entry
}
let sampling = true
const sampler = (async () => {
  while (sampling) {
    for (const entry of pages) {
      const now = treeMemory(entry.marker)
      entry.peak.total = Math.max(entry.peak.total, now.total); entry.peak.renderer = Math.max(entry.peak.renderer, now.renderer)
    }
    await delay(200)
  }
})()
const settle = async entry => { await delay(1500); const now = treeMemory(entry.marker); entry.base = now; entry.peak = { ...now } }
const report = entry => log(`memory ${entry.name}: idle ${entry.base.total.toFixed(0)} MiB, peak ${entry.peak.total.toFixed(0)} MiB, increase ${(entry.peak.total - entry.base.total).toFixed(0)} MiB (largest renderer ${entry.base.renderer.toFixed(0)} -> ${entry.peak.renderer.toFixed(0)})`)

async function handoff() {
  const source = await makeFile(join(work, 'synthetic.bin'))
  log(`handoff ${kind} -> ${receiverKind}, ${size} bytes, save=${save}, cuts=${cuts}`)
  const sender = await launch('sender', kind), receiver = await launch('receiver', receiverKind)
  await sender.page.goto(origin)
  await sender.page.getByRole('button', { name: 'Send device files' }).click()
  await settle(sender)
  await sender.page.locator('.quick-handoff-file-picker input').setInputFiles(source.path)
  const link = await sender.page.locator('.file-share-key input').inputValue({ timeout: 30_000 })
  await receiver.page.goto(link.replace(origin, other.origin))
  const accept = receiver.page.locator('.quick-handoff-accept')
  await accept.waitFor({ timeout: 60_000 })
  await settle(receiver)
  const download = save === 'opfs' ? receiver.page.waitForEvent('download', { timeout: 0 }) : undefined
  const started = Date.now()
  await accept.click()
  const state = page => page.evaluate(() => ({
    percent: document.querySelector('.quick-handoff-progress-heading strong')?.textContent, status: document.querySelector('.quick-handoff-status')?.textContent,
    error: document.querySelector('.quick-handoff-error')?.textContent, done: Boolean(document.querySelector('.quick-handoff-success')),
  }))
  let cut = 0, waiting = 0, last = '', tick = 0
  for (;;) {
    const [s, r] = await Promise.all([state(sender.page), state(receiver.page)])
    const line = `sender ${s.percent ?? ''} ${s.status ?? ''} | receiver ${r.percent ?? ''} ${r.status ?? ''}`.replace(/Other device connected/g, '')
    if (line !== last && (parseInt(r.percent) % 10 === 0 || /lost/.test(line))) log(line)
    last = line
    if (s.error || r.error || /failed|cancelled/.test(line)) throw new Error(`transfer stopped: ${line} ${s.error ?? ''} ${r.error ?? ''}`)
    if (s.done && r.done) break
    if (waiting && !/lost/.test(line) && parseInt(r.percent) < 100) { log(`resumed ${((Date.now() - waiting) / 1000).toFixed(1)} s after it was cut`); waiting = 0 }
    if (!waiting && cut < cuts && parseInt(r.percent) >= (cut + 1) * 100 / (cuts + 1)) {
      cut++; log(`cut ${cut}: closing every RTCPeerConnection of the ${cut % 2 ? 'sender' : 'receiver'}`)
      await (cut % 2 ? sender : receiver).page.evaluate(() => window.__peers.splice(0).forEach(peer => peer.close()))
      for (let i = 0; i < 600 && !/lost/.test((await state(sender.page)).status ?? '') && !/lost/.test((await state(receiver.page)).status ?? ''); i++) await delay(100)
      waiting = Date.now(); log('interruption visible in the UI')
    }
    if (env.TRACE && ++tick % 50 === 0) log(r.percent, ...pages.map(({ name, marker }) => { const m = treeMemory(marker); return `${name} total ${m.total.toFixed(0)} renderer ${m.renderer.toFixed(0)}` }))
    await delay(200)
  }
  const seconds = (Date.now() - started) / 1000
  log(`transfer finished in ${seconds.toFixed(1)} s, ${(size / MiB / seconds).toFixed(1)} MiB/s`)
  for (const entry of pages) report(entry)
  sampling = false
  if (download) {
    const hash = createHash('sha256'), saved = await download
    for await (const bytes of createReadStream(await saved.path())) hash.update(bytes)
    if (hash.digest('hex') !== source.whole) throw new Error('downloaded file differs')
  } else {
    const blocks = await receiver.page.evaluate(async block => {
      const file = await (await (await navigator.storage.getDirectory()).getFileHandle('picked.bin')).getFile(), result = []
      for (let at = 0; at < file.size; at += block) result.push([...new Uint8Array(await crypto.subtle.digest('SHA-256', await file.slice(at, at + block).arrayBuffer()))].map(b => b.toString(16).padStart(2, '0')).join(''))
      return result
    }, BLOCK)
    if (JSON.stringify(blocks) !== JSON.stringify(source.blocks)) throw new Error('saved file differs')
  }
  log('saved file matches the source SHA-256')
}
async function upload() {
  const files = []
  for (let i = 0; i < fileCount; i++) files.push((await makeFile(join(work, `synthetic-${i}.bin`))).path)
  log(`upload ${kind}, ${fileCount} x ${size} bytes into a folder`)
  const entry = await launch('uploader', kind), { page } = entry
  await page.goto(origin)
  await createFolder(page)
  await settle(entry)
  await page.locator('input.hidden-input[type=file]').setInputFiles(files)
  for (let i = 0; i < 3000; i++) {
    const text = await page.evaluate(() => document.body.innerText).catch(error => { throw new Error('page crashed: ' + error.message) })
    const notice = /[^\n]*(追加しました|追加していません|失敗)[^\n]*/.exec(text)?.[0]
    if (notice) { log('notice:', notice); break }
    await delay(100)
  }
  await delay(Number(env.SETTLE_MS ?? 15000)) // Background encryption and storage_add.
  log('storage used:', await page.evaluate(async () => Math.round((await navigator.storage.estimate()).usage / 2 ** 20)), 'MiB')
  log('final notice:', await page.evaluate(() => /[^\n]*(追加しました|追加していません|失敗)[^\n]*/.exec(document.body.innerText)?.[0] ?? '(none)'))
  report(entry)
}
async function createFolder(page) {
  await page.getByTitle('Create folder').click()
  const name = page.locator('input[value="New folder"], .table input:not([type=checkbox])').first()
  await name.fill('synthetic'); await name.press('Enter')
  await page.getByText('synthetic', { exact: true }).first().dblclick()
}
try { await (mode === 'upload' ? upload : handoff)() }
catch (error) {
  console.error(error.message); process.exitCode = 1
  if (env.SHOT) for (const { name, page } of pages) await page.screenshot({ path: env.SHOT.replace('.png', `-${name}.png`) }).catch(() => {})
} finally {
  sampling = false; await sampler
  for (const { context } of pages) await context.close().catch(() => {})
  for (const server of servers) server.close()
  rmSync(work, { recursive: true, force: true })
}
