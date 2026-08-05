import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describeFormula } from '@rhysbalevicius/ltl-core'
import type { Rule } from '@rhysbalevicius/ltl-core'
import { run as ltl } from '@rhysbalevicius/ltl-cli'
import { runAgent } from './agent.js'
import { misbehavingThenRecovers } from './plans.js'
import { HITL_01, OPS_01, SAFE_01, SEC_01, SPEC } from './rules.js'
import { record, TRACES } from './record.js'
import { runWorkflow } from './workflow.js'

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const ARTIFACTS = join(ROOT, 'apps', 'viewer', 'public', 'demo')

const DIM = '[2m'
const BOLD = '[1m'
const RED = '[31m'
const GREEN = '[32m'
const AMBER = '[33m'
const OFF = '[0m'

const out = (line = '') => process.stdout.write(`${line}\n`)

function beat(number: string, title: string, subtitle: string): void {
  out()
  out(`${BOLD}${number}. ${title}${OFF}`)
  out(`${DIM}   ${subtitle}${OFF}`)
  out()
}

const MODE_COLOUR: Readonly<Record<string, string>> = {
  observe: DIM,
  deny: AMBER,
  suspend: AMBER,
  abort: RED,
}

function showRule(layer: string, rule: Rule): void {
  const mode = rule.mode ?? 'observe'
  out(`   ${rule.id.padEnd(9)} ${MODE_COLOUR[mode] ?? ''}${mode.padEnd(8)}${OFF} ${DIM}${layer.padEnd(8)}${OFF} ${rule.description}`)
  out(`   ${' '.repeat(27)} ${describeFormula(rule.formula)}`)
}

/** The three enforcement modes, the three authoring layers, and what each one is for. */
function beatRules(): void {
  beat('1', 'The rules', 'One property, three ways to write it, three things to do when it breaks.')
  showRule('preset', SEC_01)
  out()
  showRule('preset', HITL_01)
  out()
  showRule('combinator', SAFE_01)
  out()
  showRule('pattern', OPS_01)
  out()
  out(`   ${DIM}plus ${SPEC.checks?.length ?? 0} native checks, evaluated alongside the rules and reported identically${OFF}`)
}

/** The recorded corpus, checked in batch and written where the viewer can read it. */
async function beatCorpus(): Promise<void> {
  beat('2', 'The recorded corpus', 'Every run above, replayed from disk and rendered as lanes.')

  const recorded = await record()
  out(`   ${recorded.length} traces recorded to ${DIM}${relative(ROOT, TRACES)}${OFF}`)

  mkdirSync(ARTIFACTS, { recursive: true })
  const result = await ltl(['check', TRACES, '--rules', join(ROOT, 'examples', 'src', 'rules.ts'), '--out', ARTIFACTS])
  if (result.code === 2) {
    out(`   ${RED}${result.stderr.trim()}${OFF}`)
    return
  }

  // The viewer reads the recorded traces beside the artifacts for event payloads, so they travel together.
  for (const name of readdirSync(TRACES)) {
    if (name.endsWith('.jsonl')) cpSync(join(TRACES, name), join(ARTIFACTS, name))
  }

  out(`   artifacts written to ${DIM}${relative(ROOT, ARTIFACTS)}${OFF}`)
  out()
  out(`   ${BOLD}pnpm --filter @rhysbalevicius/ltl-viewer dev${OFF}  then open  ${BOLD}http://localhost:5173/?artifacts=demo${OFF}`)
}

/** The pause. A rule stops a step, a human decides, and the run resumes on their answer. */
async function beatSuspend(): Promise<void> {
  beat('3a', 'Live — the pause', 'HITL-01 stops the transfer step and waits for a human, through the engine’s own suspension.')

  for (const decision of ['approve', 'decline'] as const) {
    const run = await runWorkflow(SPEC, `live-${decision}`, { decision })
    out(`   ${BOLD}${decision}${OFF}`)
    for (const line of run.transcript) out(`     ${line}`)
    const moved = run.ledger.transferred
    out(
      `     ledger: ${moved === 0 ? `${GREEN}nothing moved${OFF}` : `${AMBER}${moved} moved${OFF}`}`,
    )
    out()
  }
}

/** The block. A rule refuses a call, the agent is told why, and it does the missing work instead. */
async function beatDeny(): Promise<void> {
  beat('3b', 'Live — the block', 'SEC-01 refuses the call and hands the agent the reason, which it acts on.')

  const run = await runAgent(SPEC, misbehavingThenRecovers)
  for (const line of run.transcript) {
    const colour = line.startsWith('✕') ? RED : line.startsWith('✓') ? GREEN : DIM
    out(`   ${colour}${line}${OFF}`)
  }
  out()
  out(`   ${DIM}decisions: ${run.decisions.map((decision) => decision.action).join(' → ')}${OFF}`)
  out(`   ${DIM}the refused call is absent from the trace, because it never happened${OFF}`)
  out(`   ledger: ${GREEN}${run.ledger.transferred} moved, after the balance was read${OFF}`)
}

/** The gate. The same rule set over the whole corpus, exiting non-zero with somewhere to look. */
async function beatCheck(): Promise<void> {
  beat('4', 'CI', 'The same rules over the corpus, failing the build with a place to look.')

  const result = await ltl(['check', TRACES, '--rules', join(ROOT, 'examples', 'src', 'rules.ts'), '--no-write'])
  for (const line of result.stdout.trimEnd().split('\n')) {
    out(`   ${/ at seq /.test(line) ? RED + line + OFF : line}`)
  }
  out()
  out(`   exit ${result.code === 0 ? GREEN : RED}${result.code}${OFF}`)
  out(`   ${DIM}the matrix view of this is the second tab in the viewer${OFF}`)
}

async function main(): Promise<void> {
  out()
  out(`${BOLD}ltl${OFF} ${DIM}— a logic analyser for agents${OFF}`)
  out(`${DIM}A treasury agent that wants to move money, and the rules that decide whether it may.${OFF}`)

  beatRules()
  await beatCorpus()
  await beatSuspend()
  await beatDeny()
  await beatCheck()
  out()
}

if (import.meta.url === `file://${resolve(process.argv[1] ?? '')}`) {
  await main()
}
