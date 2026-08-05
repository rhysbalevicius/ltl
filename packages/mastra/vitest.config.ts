import { defineConfig } from 'vitest/config'

// A workspace-private condition, not the conventional `source`: that one is also published by third-party packages, and
// honouring it would send the runtime looking for their TypeScript inside node_modules.
const conditions = ['ltl-source', 'import', 'module', 'node', 'default']

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
})
