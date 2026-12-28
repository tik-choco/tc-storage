// Real-mistl check: add several files at once, and expect the vault to store all of them and the
// file list without waiting for its next cycle. A second browser then restores the list.
// Signaling uses the relay inside the isolated mistl; nothing leaves the machine.
//
//   npm run build
//   PLAYWRIGHT_CORE=/path/to/playwright-core MISTL=/path/to/mistl node scripts/vault-many-files.mjs
//
// MISTL must be a release binary, not a wrapper that talks to your everyday daemon.
// FILES=6  SIZE_KB=512  LIMIT_S=30  DIST=dist  (another DIST compares an older build)
// Synthetic data and the mistl state are written below TMPDIR and removed at the end.
import { deriveAutoRoom, generateVaultCode } from '@tik-choco/mistvault'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'

const env = process.env
if (!env.MISTL) throw new Error('Set MISTL to a mistl release binary')
const { chromium } = createRequire(import.meta.url)(env.PLAYWRIGHT_CORE ?? 'playwright-core')
const count = Number(env.FILES ?? 6), size = Number(env.SIZE_KB ?? 512) * 1024, limit = Number(env.LIMIT_S ?? 30)
const dist = resolve(env.DIST ?? 'dist')
const work = mkdtempSync(join(tmpdir(), 'vault-many-'))
const delay = ms => new Promise(r => setTimeout(r, ms))
const log = (...values) => console.log(new Date().toISOString().slice(11, 19), ...values)
async function until(what, seconds, check) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await delay(200)) {
    const value = await check()
    if (value) return value
  }
  throw new Error(`Timed out after ${seconds} s: ${what}`)
}
const freePort = () => new Promise(r => {
  const probe = createTcpServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => r(port)) })
})

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' }
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://x').pathname
  try {
    const body = await readFile(join(dist, path === '/' ? 'index.html' : path))
    response.writeHead(200, { 'content-type': types[extname(path) || '.html'] ?? 'application/octet-stream' }).end(body)
  } catch { response.writeHead(404).end() }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const origin = 'http://localhost:' + server.address().port

const code = generateVaultCode(), room = await deriveAutoRoom('tc-vault', code)
const relay = 'ws://127.0.0.1:' + await freePort()
let mistl
function startMistl() {
  const base = join(work, 'state'), home = join(work, 'home')
  // The state path contains the release channel, which depends on the binary.
  for (const channel of ['stable', 'beta', 'dev']) {
    const config = join(base, channel, 'many', 'config'), data = join(base, channel, 'many', 'data')
    mkdirSync(config, { recursive: true }); mkdirSync(data, { recursive: true })
    writeFileSync(join(config, 'config.toml'), `[ui]\nenabled = false\nlisten = "127.0.0.1:0"\n[update]\nauto_check = false\nauto_apply = false\n`
      + `[network]\nsignaling_relays = ["${relay}"]\nice_servers = []\n`
      + `[nostr]\nenabled = true\nlisten = "${relay.slice(5)}"\nsignaling_bridge = false\nrooms = []\n`
      + `[escrow]\nenabled = true\nrooms = ["${room}"]\n`)
    writeFileSync(join(data, 'network-state.json'), JSON.stringify({ schema: 1, enabled: true }) + '\n')
  }
  mkdirSync(home, { recursive: true })
  const output = openSync(join(work, 'mistl.log'), 'a')
  mistl = spawn(resolve(env.MISTL), ['--state-dir', base, '--instance', 'many', '--no-tray', 'daemon', 'run'],
    { stdio: ['ignore', output, output], env: { PATH: env.PATH, TMPDIR: work, HOME: home, RUST_LOG: 'mistl=info' } })
  closeSync(output)
}

const contexts = []
async function launch(name) {
  const context = await chromium.launchPersistentContext(join(work, name), { headless: true, locale: 'en-US' })
  contexts.push(context)
  await context.route(url => url.origin !== origin, route => route.request().url().endsWith('/relays.json')
    ? route.fulfill({ json: [relay], headers: { 'access-control-allow-origin': '*' } }) : route.abort())
  await context.addInitScript(vault => {
    try {
      localStorage.setItem('tc-storage-onboarding-done-v1', '1')
      if (!localStorage.getItem('tc-vault:settings-v1')) localStorage.setItem('tc-vault:settings-v1', JSON.stringify({ v: 1, code: vault, mode: 'auto', room: '', rev: 1 }))
    } catch { /* opaque origin */ }
  }, code)
  const page = context.pages()[0] ?? await context.newPage()
  page.on('pageerror', error => log(name, 'page error:', error.message))
  if (env.DEBUG) page.on('console', message => log(name, message.text().slice(0, 300)))
  await page.goto(origin)
  return page
}
const state = page => page.evaluate(() => {
  const app = JSON.parse(localStorage.getItem('tc-vault:app:tc-storage:v1') ?? '{}')
  return { seq: app.lastSeq ?? 0, dirty: app.dirty, savedAt: app.savedAt ?? 0, restoredAt: app.restoredAt ?? 0, parts: Object.keys(app.parts ?? {}).length }
})
const names = Array.from({ length: count }, (_, i) => `many-${i + 1}.bin`)

try {
  startMistl()
  await until('mistl relay', 20, () => {
    if (mistl.exitCode !== null) throw new Error('mistl exited early')
    return fetch(relay.replace('ws', 'http'), { signal: AbortSignal.timeout(500) }).then(() => true, () => false)
  })
  const page = await launch('first')
  await page.getByTitle('Create folder').click()
  const input = page.locator('input[value="New folder"], .table input:not([type=checkbox])').first()
  await input.fill('synthetic'); await input.press('Enter')
  await page.getByText('synthetic', { exact: true }).first().dblclick()
  await until('first save of the empty list', 60, async () => { const s = await state(page); return s.seq > 0 && s.dirty === false })
  log(`connected; adding ${count} files of ${size} bytes`)

  const before = await state(page), started = Date.now()
  await page.locator('input.hidden-input[type=file]').setInputFiles(names.map(name => ({ name, mimeType: 'application/octet-stream', buffer: randomBytes(size) })))
  let last = ''
  const saved = await until('file list saved', 180, async () => {
    const s = await state(page), line = `parts ${s.parts}/${count}, list ${s.seq > before.seq && s.dirty === false ? 'saved' : 'pending'}`
    if (line !== last) log(`+${((Date.now() - started) / 1000).toFixed(1)} s`, last = line)
    return s.seq > before.seq && s.dirty === false && s.parts >= count && s
  })
  const seconds = (saved.savedAt - started) / 1000
  log(`RESULT files=${count} seconds=${seconds.toFixed(1)}`)

  const second = await launch('second')
  await until('second browser restores the list', 60, async () => (await state(second)).restoredAt > 0)
  await second.getByText('synthetic', { exact: true }).first().dblclick()
  for (const name of names) await second.getByText(name, { exact: true }).first().waitFor({ timeout: 10_000 })
  log(`second browser lists all ${count} files`)
  if (seconds > limit) throw new Error(`Saving took ${seconds.toFixed(1)} s; expected at most ${limit} s`)
} catch (error) {
  console.error(error.message); process.exitCode = 1
  if (env.DEBUG) console.error(readFileSync(join(work, 'mistl.log'), 'utf8').slice(-4000))
} finally {
  for (const context of contexts) await context.close().catch(() => {})
  server.close()
  if (mistl && mistl.exitCode === null && mistl.signalCode === null) {
    const exited = new Promise(r => mistl.once('exit', r))
    mistl.kill()
    const force = setTimeout(() => mistl.kill('SIGKILL'), 10_000)
    await exited; clearTimeout(force)
  }
  rmSync(work, { recursive: true, force: true })
}
