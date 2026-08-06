import { defineConfig } from 'tsup'

export default defineConfig({
  // The guard and the fixture recorder are separate entries because they belong to separate moments: one runs wherever the
  // agent runs, the other only ever runs where a test does. Splitting them keeps `node:fs` off the path a deployment loads.
  entry: ['src/index.ts', 'src/testing.ts'],
  format: ['esm'],
  target: 'es2022',
  dts: true,
  sourcemap: true,
  treeshake: true,
  clean: true,
})
