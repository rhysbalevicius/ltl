import { defineConfig } from 'vitest/config'

const conditions = ['ltl-source', 'import', 'module', 'node', 'default']

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
})
