// Runs the folder key handover between the web app (as the owner) and tools/storage-cli (as the
// requester), each in the current version and in the last P-256-only version: real code on both
// sides, real signatures, only the transport is a pipe. Needs Go and the git history.
// See docs/folder-access-key-exchange.md.
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const p256Commit = 'b10040b'
const root = fileURLToPath(new URL('..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'tc-storage-interop-'))
try {
  // Compiled apart from dist-test, so that `npm run test` can run at the same time. The output has
  // to stay below the project directory for its imports from node_modules to resolve.
  const output = join(root, 'node_modules', '.cache', 'folder-access-interop')
  rmSync(output, { recursive: true, force: true })
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.test.json', '--outDir', output], { cwd: root, stdio: 'inherit' })
  const archive = execFileSync('git', ['archive', p256Commit, 'tools/storage-cli'], { cwd: root, maxBuffer: 1 << 28 })
  execFileSync('tar', ['-x', '-C', work], { input: archive })
  const test = 'internal/app/interop_test.go'
  const current = join(root, 'tools/storage-cli')
  const p256 = join(work, 'tools/storage-cli')
  copyFileSync(join(current, test), join(p256, test))
  const run = (version, cwd) => new Promise((resolve) => {
    const child = spawn('go', ['test', '-count=1', '-v', '-run', 'TestInteropFolderShareWithWebApp', './internal/app'], {
      cwd, env: { ...process.env, TC_INTEROP_CLI: version, TC_INTEROP_PEER: join(output, 'tests/cliInteropPeer.js') },
    })
    let log = ''
    child.stdout.on('data', (chunk) => { log += chunk })
    child.stderr.on('data', (chunk) => { log += chunk })
    child.on('error', (error) => resolve({ version, code: 1, log: String(error) }))
    child.on('close', (code) => resolve({ version, code, log }))
  })
  const results = []
  for (const { version, code, log } of await Promise.all([run('current', current), run('p256', p256)])) {
    console.log(`--- CLI ${version}: ${code === 0 ? 'ok' : 'FAILED'}\n${log}`)
    if (code !== 0) process.exitCode = 1
    // `go test` also succeeds when a test is skipped or not found, so look for each result.
    for (const web of ['current', 'p256']) {
      const passed = log.includes(`--- PASS: TestInteropFolderShareWithWebApp/web_${web} `)
      results.push(`CLI ${version}, web app ${web}: ${passed ? 'passed' : 'FAILED'}`)
      if (!passed) process.exitCode = 1
    }
  }
  console.log(results.join('\n'))
} finally {
  rmSync(work, { recursive: true, force: true })
}
