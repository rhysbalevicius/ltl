import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import process from 'node:process'
import { defineConfig } from 'vite'

const LIVE_SERVER = process.env['LTL_DEMO_SERVER'] ?? 'http://127.0.0.1:8787'

export default defineConfig({
  // Relative, so a static build can be mounted at any path a docsite gives it without being rebuilt for that path.
  base: process.env['LTL_DEMO_BASE'] ?? './',
  plugins: [react(), tailwindcss()],
  // Read the workspace packages from source, so the demo never renders against a stale build.
  resolve: { conditions: ['ltl-source', 'import', 'module', 'browser', 'default'] },
  server: { proxy: { '/api': { target: LIVE_SERVER, changeOrigin: true } } },
  build: { outDir: 'dist', sourcemap: true },
})
