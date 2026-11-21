import { defineConfig } from 'vite'
import { devtools } from '@tanstack/devtools-vite'

import viteReact from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// 9.1: the shell-only build. The host serves app/dist as a static SPA (no SSR), so
// the Start plugin is not used; index.html and src/client.tsx are the entry.
const config = defineConfig({
  // 9.1b P4 (runtime crash): app/node_modules packages are symlinks into the main
  // checkout, so app source resolves `react` through the link while deps resolve
  // it from the .bun store — two Reacts in one bundle, and hooks read a null
  // dispatcher. dedupe forces one copy (resolve.dedupe is the intended switch).
  resolve: { tsconfigPaths: true, dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'] },
  plugins: [devtools(), tailwindcss(), viteReact()],
  server: {
    // Dev only: the host serves API from its own port (4848 by default). Same-origin
    // so the app never needs CORS (9.1 Q2). `bun run build`+host is the real path.
    proxy: { '/api': 'http://127.0.0.1:4848' },
    // 9.1 Q9: the app is one frame of a party — the dev/preview servers set the
    // same no-frames header the host serves (server.ts appResponse).
    headers: { 'Content-Security-Policy': "frame-src 'none'" },
  },
  preview: {
    headers: { 'Content-Security-Policy': "frame-src 'none'" },
  },
})

export default config
