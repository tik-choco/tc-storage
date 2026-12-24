import { defineConfig, loadEnv } from 'vite'
import type { Connect, Plugin, ViteDevServer } from 'vite'
import preact from '@preact/preset-vite'

const noopViteClientModule = `
import "/@vite/env";

const sheets = new Map()

export const createHotContext = () => ({
  data: {},
  accept() {},
  acceptExports() {},
  dispose() {},
  prune() {},
  decline() {},
  invalidate() {},
  on() {},
  off() {},
  send() {},
})

export const updateStyle = (id, content) => {
  let style = sheets.get(id)
  if (!style) {
    style = document.createElement('style')
    style.setAttribute('type', 'text/css')
    style.setAttribute('data-vite-dev-id', id)
    document.head.appendChild(style)
    sheets.set(id, style)
  }
  style.textContent = content
}

export const removeStyle = (id) => {
  const style = sheets.get(id)
  if (style) {
    style.remove()
    sheets.delete(id)
  }
}
`

const noopViteHmrClientPlugin = (): Plugin => ({
  name: 'tc-storage:no-vite-hmr-client',
  enforce: 'pre',
  configureServer(server: ViteDevServer) {
    const handle: Connect.NextHandleFunction = (req, res, next) => {
      if (req.url?.split('?')[0] !== '/@vite/client') {
        next()
        return
      }

      res.setHeader('Content-Type', 'text/javascript')
      res.end(noopViteClientModule)
    }

    server.middlewares.use(handle)
  },
  resolveId(id: string) {
    return id === '/@vite/client' || id === '@vite/client'
      ? '\0tc-storage:no-vite-hmr-client'
      : null
  },
  load(id: string) {
    return id === '\0tc-storage:no-vite-hmr-client'
      ? noopViteClientModule
      : null
  },
})

// The native WASM room stack also has a storage responder. Even without an
// app storage_* call, a native storage request could access the origin's
// ordinary OPFS. Gate just the WASM OPFS import (not the browser API), so
// guest transfers can still use their own temporary download directories.
// Transform the npm package bridge rather than editing its artifact:
// a package upgrade that changes its shape must fail closed.
function mistGuestStoragePlugin(): Plugin {
  return {
    name: 'tc-storage:mist-guest-opfs',
    enforce: 'pre',
    transform(code, id) {
      const moduleId = id.replace(/\\/g, '/').split('?')[0]
      const isMistModule = moduleId.endsWith('/node_modules/@tik-choco/mistlib/mistlib_wasm.js')
      const isOptimizedMist = /\/node_modules\/\.vite\/[^/]+\/@tik-choco_mistlib\.js$/.test(moduleId)
      if (!isMistModule && !isOptimizedMist) return
      const bridge = 'const ret = arg0.getDirectory();'
      if (code.split(bridge).length !== 2) throw new Error('Mistlib OPFS bridge changed; review guest storage isolation')
      return 'let tcMistOpfsEnabled = true;\n' +
        'export function disableMistOpfsForGuest() { tcMistOpfsEnabled = false; }\n' +
        code.replace(bridge, "const ret = tcMistOpfsEnabled ? arg0.getDirectory() : Promise.reject(new DOMException('Guest mist storage disabled', 'NotAllowedError'));")
    },
  }
}

// GitHub Pages cannot send response headers, so the policy ships as a <meta> tag.
// Build only: the dev server relies on inline scripts.
// - 'wasm-unsafe-eval': mistlib is WebAssembly. It does not allow JavaScript eval.
// - worker-src blob: mistlib hashes storage blocks in a worker created from a Blob.
//   'self' covers the pdf.js and OPFS workers and the service worker.
const contentSecurityPolicy = [
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ')

function contentSecurityPolicyPlugin(): Plugin {
  return {
    name: 'tc-storage:content-security-policy',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      // Prepended so the policy is active before any script is discovered.
      handler: () => [{
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: contentSecurityPolicy },
        injectTo: 'head-prepend',
      }],
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const hmrEnabled = env.VITE_HMR_ENABLED !== 'false'
  const hmrHost = env.VITE_HMR_HOST
  const hmrProtocol = env.VITE_HMR_PROTOCOL
  const hmrClientPort = env.VITE_HMR_CLIENT_PORT
    ? Number(env.VITE_HMR_CLIENT_PORT)
    : undefined
  const base = env.VITE_BASE_PATH || '/'
  const debugLogsEnabled = env.VITE_ENABLE_DEBUG_LOGS === 'true'

  return {
    base,
    // Keep WASM/snippet URLs relative to the real package and run the guest gate.
    optimizeDeps: { exclude: ['@tik-choco/mistlib'] },
    test: {
      dir: 'src',
      server: { deps: { inline: ['@tik-choco/mistlib'] } },
    },
    build: {
      rolldownOptions: {
        output: {
          minify:
            mode === 'production' && !debugLogsEnabled
              ? { compress: { dropConsole: true } }
              : undefined,
        },
      },
    },
    plugins: [
      !hmrEnabled && noopViteHmrClientPlugin(),
      mistGuestStoragePlugin(),
      contentSecurityPolicyPlugin(),
      preact(),
    ].filter(Boolean),
    server: {
      allowedHosts: hmrHost ? [hmrHost] : true,
      hmr: !hmrEnabled
        ? false
        : hmrHost
        ? {
            host: hmrHost,
            protocol: hmrProtocol === 'ws' ? 'ws' : 'wss',
            clientPort: hmrClientPort,
          }
        : undefined,
    },
  }
})
