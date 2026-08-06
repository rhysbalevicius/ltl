import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describeFormula } from '@rhysbalevicius/ltl-core'
import type { Rule } from '@rhysbalevicius/ltl-core'
import { run as ltl } from '@rhysbalevicius/ltl-cli'
import { HITL_01, LIFE_01, OPS_01, SAFE_01, SEC_01, SPEC } from './rules.js'
import { record, TRACES, writeScenarios, writeSource } from './record.js'

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const ARTIFACTS = join(ROOT, 'apps', 'demo', 'public', 'demo')
const RULES = join(ROOT, 'examples', 'src', 'rules.ts')

const DIM = '[2m'
const BOLD = '[1m'
const RED = '[31m'
const GREEN = '[32m'
const AMBER = '[33m'
const OFF = '[0m'

const out = (line = '') => process.stdout.write(`${line}\n`)

const MODE_COLOUR: Readonly<Record<string, string>> = {
  observe: DIM,
  deny: AMBER,
  suspend: AMBER,
  abort: RED,
}

function showRule(layer: string, rule: Rule): void {
  const mode = rule.mode ?? 'observe'
  out(`  ${rule.id.padEnd(9)} ${MODE_COLOUR[mode] ?? ''}${mode.padEnd(8)}${OFF} ${DIM}${layer.padEnd(11)}${OFF} ${rule.description}`)
  out(`  ${' '.repeat(30)} ${describeFormula(rule.formula)}`)
}

/** Every property the corpus is checked against, with the logic each one compiles to and the mode it enforces in. */
function showRules(): void {
  out()
  out(`${BOLD}Rules${OFF}  ${DIM}three authoring layers, three enforcement modes, one AST${OFF}`)
  out()
  showRule('preset', SEC_01)
  showRule('preset', HITL_01)
  showRule('combinator', SAFE_01)
  showRule('pattern', OPS_01)
  showRule('preset', LIFE_01)
  out()
  out(`  ${DIM}plus ${SPEC.checks?.length ?? 0} native checks, evaluated alongside the rules and reported identically${OFF}`)
}

/** The recorded corpus, checked in batch and written where the demo can read it. */
async function recordCorpus(): Promise<number> {
  out()
  out(`${BOLD}Corpus${OFF}  ${DIM}every run recorded once, so the demo replays real traces${OFF}`)
  out()

  const recorded = await record()
  out(`  ${recorded.length} traces recorded to ${DIM}${relative(ROOT, TRACES)}${OFF}`)

  mkdirSync(ARTIFACTS, { recursive: true })
  const result = await ltl(['check', TRACES, '--rules', RULES, '--out', ARTIFACTS])
  if (result.code === 2) {
    out(`  ${RED}${result.stderr.trim()}${OFF}`)
    return result.code
  }

  // The demo reads the recorded traces beside the artifacts for event payloads, so they travel together.
  for (const name of readdirSync(TRACES)) {
    if (name.endsWith('.jsonl')) cpSync(join(TRACES, name), join(ARTIFACTS, name))
  }
  writeScenarios(ARTIFACTS, recorded)
  writeSource(ARTIFACTS)

  out(`  artifacts written to ${DIM}${relative(ROOT, ARTIFACTS)}${OFF}`)
  return result.code
}

/** The same rule set over the whole corpus, exiting non-zero with somewhere to look. */
async function check(): Promise<number> {
  out()
  out(`${BOLD}CI${OFF}  ${DIM}the same rules over the corpus, failing the build with a place to look${OFF}`)
  out()

  const result = await ltl(['check', TRACES, '--rules', RULES, '--no-write'])
  for (const line of result.stdout.trimEnd().split('\n')) {
    out(`  ${/ at seq /.test(line) ? RED + line + OFF : line}`)
  }
  out()
  out(`  exit ${result.code === 0 ? GREEN : RED}${result.code}${OFF}`)
  return result.code
}

async function main(): Promise<void> {
  out()
  out(`${BOLD}ltl${OFF} ${DIM}— a logic analyser for agents${OFF}`)
  out(`${DIM}An on-call responder that wants to restart production, and the rules that decide whether it may.${OFF}`)

  showRules()
  const recorded = await recordCorpus()
  if (recorded === 2) return
  await check()

  out()
  out(`${DIM}The graph, the execution, and the violations are in the demo:${OFF}`)
  out(`  ${BOLD}pnpm demo:web${OFF}   ${DIM}replay only${OFF}`)
  out(`  ${BOLD}pnpm demo:live${OFF}  ${DIM}adds live runs, with ANTHROPIC_API_KEY set${OFF}`)
  out()
}

if (import.meta.url === `file://${resolve(process.argv[1] ?? '')}`) {
  await main()
}
