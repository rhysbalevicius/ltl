import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { index: 'src/index.ts', cli: 'src/cli.ts' },
  format: ['esm'],
  target: 'es2022',
  dts: { entry: { index: 'src/index.ts' } },
  sourcemap: true,
  treeshake: true,
  clean: true,
  // The binary carries the engine rather than resolving it, so `ltl` runs from a checkout as readily as from an install.
  noExternal: ['@rhysbalevicius/ltl-core'],
})
