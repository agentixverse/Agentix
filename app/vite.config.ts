import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import { devtools } from '@tanstack/devtools-vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const HOST_PORT = process.env.AGENTIX_PORT ?? '4848'
const HOST_ORIGIN = `http://127.0.0.1:${HOST_PORT}`

// Every bare route prefix served by host-old/src/api/server.ts.
const HOST_API_PREFIXES = [
  '/health',
  '/ready',
  '/sectors',
  '/orbs',
  '/missions',
  '/market',
  '/threads',
  '/templates',
  '/deployments',
  '/tests',
  '/issues',
  '/adjustments',
  '/actions',
  '/journal',
  '/tradespace',
  '/price_source',
  '/sandboxes',
  '/bus',
  '/wallet',
  '/treasury',
]

// Shared by server + preview: forward all bare host API routes to host-old
// (default 4848), while browser navigations (GET + Accept: text/html) fall
// through to the SPA index.html so deep-links like /issues/1 work.
const hostProxy = Object.fromEntries(
  HOST_API_PREFIXES.map((prefix) => [
    prefix,
    {
      target: HOST_ORIGIN,
      bypass(req: IncomingMessage) {
        if (req.method === 'GET' && req.headers.accept?.includes('text/html')) {
          return '/index.html'
        }
      },
    },
  ]),
)

function devTokenPlugin(): Plugin {
  return {
    name: 'agentix-dev-token',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__dev/token', (_req, res) => {
        const dataDir = process.env.AGENTIX_DATA_DIR
          ? resolve(process.env.AGENTIX_DATA_DIR)
          : join(REPO_ROOT, '.data')
        const tokenPath = join(dataDir, 'api.token')
        const token = existsSync(tokenPath) ? readFileSync(tokenPath, 'utf8').trim() : null
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ token: token && token.length >= 32 ? token : null }))
      })
    },
  }
}

// 9.1: the shell-only build. The host serves app/dist as a static SPA (no SSR), so
// the Start plugin is not used; index.html and src/client.tsx are the entry.
const config = defineConfig({
  // 9.1b P4 (runtime crash): app/node_modules packages are symlinks into the main
  // checkout, so app source resolves `react` through the link while deps resolve
  // it from the .bun store — two Reacts in one bundle, and hooks read a null
  // dispatcher. dedupe forces one copy (resolve.dedupe is the intended switch).
  resolve: { tsconfigPaths: true, dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'] },
  plugins: [devTokenPlugin(), devtools(), tailwindcss(), viteReact()],
  server: {
    // Dev only: forward all bare host API routes to host-old (default 4848),
    // while letting browser navigations (GET + Accept: text/html) fall through
    // to Vite's SPA index.html so deep-links like /issues/1 or /actions/1 work.
    proxy: hostProxy,
    // 9.1 Q9: the app is one frame of a party — the dev/preview servers set the
    // same no-frames header the host serves (server.ts appResponse).
    headers: { 'Content-Security-Policy': "frame-src 'none'" },
  },
  preview: {
    proxy: hostProxy,
    headers: { 'Content-Security-Policy': "frame-src 'none'" },
  },
})

export default config
