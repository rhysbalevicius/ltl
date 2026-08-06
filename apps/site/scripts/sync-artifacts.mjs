import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

/**
 * Copies the recorded corpus the demo replays into the site's static assets.
 *
 * The artifacts are committed once, beside the app that produces them, and the site takes a copy at build time rather than
 * holding a second original — so the copy is a build product and there is nothing to assert about it. What is worth
 * asserting is that the committed originals are complete enough to publish, which is what `--check` does.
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
  const problems = []

  for (const required of ['summary.json', 'scenarios.json', 'source.json']) {
    if (!names.includes(required)) problems.push(`no ${required}`)
  }

  const scenarios = names.includes('scenarios.json')
    ? JSON.parse(readFileSync(join(SOURCE, 'scenarios.json'), 'utf8'))
    : { runs: [] }

  // Every run the site offers has to have both halves: the events to replay and the verdicts to read against them.
  for (const run of scenarios.runs ?? []) {
    if (!names.includes(`${run.id}.jsonl`)) problems.push(`${run.id}: no trace`)
    if (!names.includes(`${run.id}.verdicts.jsonl`)) problems.push(`${run.id}: no verdict stream`)
  }

  if (problems.length > 0) {
    process.stderr.write(`the published corpus is incomplete: ${problems.join(', ')}\n`)
    process.stderr.write('run `pnpm demo` to record it\n')
    process.exit(1)
  }

  process.stdout.write(`publishable corpus: ${scenarios.runs?.length ?? 0} runs, ${names.length} files\n`)
  process.exit(0)
}

rmSync(TARGET, { recursive: true, force: true })
cpSync(SOURCE, TARGET, { recursive: true })
process.stdout.write(`site artifacts: copied ${names.length} files\n`)
