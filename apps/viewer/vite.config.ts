import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Read the workspace packages from source, so the viewer never renders against a stale build.
  resolve: { conditions: ['ltl-source', 'import', 'module', 'browser', 'default'] },
  build: { outDir: 'dist', sourcemap: true },
})
