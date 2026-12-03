import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    host: true,
    // 5173/8787 belong to the Even Translate app next door.
    port: 5174,
    // Vite 7 rejects requests whose Host header is not allow-listed (DNS
    // rebinding protection). The phone reaches the dev server through
    // Tailscale, so the ts.net names must be listed.
    allowedHosts: ['vm1.taila677f1.ts.net', '.ts.net'],
    // The phone talks to the dev server only; Vite forwards /api to the local
    // NotebookLM proxy. Keeps CORS and the Even network whitelist simple.
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api/, ''),
      },
    },
  },
  build: { target: 'esnext' },
})
