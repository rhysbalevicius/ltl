import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * Copies the recorded corpus the demo replays into the site's static assets.
 *
 * The artifacts are committed once, beside the app that produces them, and the site takes a copy at build time rather than
 * holding a second original. `--check` asserts the copy would be a no-op, which is what a test needs to know.
 */
const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE = join(HERE, '..', '..', 'demo', 'public', 'demo')
const TARGET = join(HERE, '..', 'public', 'demo')

const check = process.argv.includes('--check')

if (!existsSync(SOURCE)) {
  process.stderr.write(`no artifacts at ${SOURCE} — run \`pnpm demo\` to record them\n`)
  process.exit(1)
}

const names = readdirSync(SOURCE).sort()

if (check) {
  const missing = names.filter((name) => !existsSync(join(TARGET, name)))
  const stale = names.filter(
    (name) =>
      existsSync(join(TARGET, name)) &&
      readFileSync(join(SOURCE, name)).compare(readFileSync(join(TARGET, name))) !== 0,
  )
  if (missing.length > 0 || stale.length > 0) {
    process.stderr.write(`site artifacts are out of date: ${[...missing, ...stale].join(', ')}\n`)
    process.stderr.write('run `pnpm --filter @rhysbalevicius/ltl-site run sync`\n')
    process.exit(1)
  }
  process.stdout.write(`site artifacts: ${names.length} files, in sync\n`)
  process.exit(0)
}

rmSync(TARGET, { recursive: true, force: true })
cpSync(SOURCE, TARGET, { recursive: true })
process.stdout.write(`site artifacts: copied ${names.length} files\n`)
