import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { IndexHtmlTransformHook, Plugin } from 'vite'
import viteConfig from '../vite.config.js'

test('production HTML starts with a policy that blocks injected scripts', async () => {
  const config = await viteConfig({ command: 'build', mode: 'production' })
  const plugin = (config.plugins as Plugin[]).find((item) => item?.name === 'tc-storage:content-security-policy')
  assert.equal(plugin?.apply, 'build')

  const hook = plugin.transformIndexHtml as { handler: IndexHtmlTransformHook }
  const tags = await (hook.handler as () => unknown)() as Array<{ attrs: Record<string, string>; injectTo: string }>
  assert.equal(tags.length, 1)
  assert.equal(tags[0].injectTo, 'head-prepend')
  assert.equal(tags[0].attrs['http-equiv'], 'Content-Security-Policy')

  const directives = Object.fromEntries(tags[0].attrs.content.split('; ').map((directive) => {
    const [name, ...sources] = directive.split(' ')
    return [name, sources]
  }))
  assert.deepEqual(directives['script-src'], ["'self'", "'wasm-unsafe-eval'"])
  assert.deepEqual(directives['worker-src'], ["'self'", 'blob:'])
  assert.deepEqual(directives['object-src'], ["'none'"])
  assert.deepEqual(directives['base-uri'], ["'none'"])
})

test('index.html has no inline script the policy would block', () => {
  const html = readFileSync('index.html', 'utf8')
  for (const [tag] of html.matchAll(/<script\b[^>]*>/g)) assert.match(tag, /\ssrc=/)
  assert.doesNotMatch(html, /\son[a-z]+=/i)
})
