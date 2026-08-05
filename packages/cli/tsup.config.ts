import { defineConfig } from 'tsup'
import type { Options } from 'tsup'

const shared: Options = {
  format: ['esm'],
  target: 'es2022',
  sourcemap: true,
  treeshake: true,
}

export default defineConfig([
  // The library entry resolves the engine, so a consumer holding both gets one copy and `instanceof` keeps working.
  {
    ...shared,
    entry: { index: 'src/index.ts' },
    dts: { entry: { index: 'src/index.ts' } },
    clean: true,
  },
  // The binary carries the engine rather than resolving it, so `ltl` runs from a checkout as readily as from an install.
  {
    ...shared,
    entry: { cli: 'src/cli.ts' },
    dts: false,
    clean: false,
    noExternal: ['@rhysbalevicius/ltl-core'],
  },
])
