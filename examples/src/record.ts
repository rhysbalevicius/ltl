import { mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { runAgent } from './agent.js'
import { AGENT_PLANS } from './plans.js'
import { SPEC } from './rules.js'
import { runWorkflow } from './workflow.js'

export const TRACES = join(dirname(dirname(fileURLToPath(import.meta.url))), 'traces')

/**
 * Timestamps are handed in rather than read from the clock.
 *
 * A recorded corpus is checked in, so a run that stamps wall-clock times would rewrite every file on every recording and make
 * the diff meaningless. Each run starts from the same instant and advances a second per event, which is enough for the viewer
 * to show elapsed time and stable enough to commit.
 */
function clock(): () => number {
  let tick = 0
  return () => 1_754_400_000_000 + tick++ * 1_000
}

export type Recorded = { id: string; events: number; violations: number }

/** Runs every agent plan and every workflow variant, recording each as one JSONL trace. */
export async function record(dir: string = TRACES): Promise<Recorded[]> {
  mkdirSync(dir, { recursive: true })
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.jsonl')) rmSync(join(dir, name))
  }

  const recorded: Recorded[] = []

  for (const plan of AGENT_PLANS) {
    const run = await runAgent(SPEC, plan, { dir, now: clock() })
    recorded.push({
      id: plan.id,
      events: run.events.length,
      violations: run.decisions.filter((decision) => decision.action !== 'observe').length,
    })
  }

  const workflows = [
    ['workflow-approved', 'approve'],
    ['workflow-declined', 'decline'],
    ['workflow-left-suspended', undefined],
  ] as const

  for (const [id, decision] of workflows) {
    const run = await runWorkflow(SPEC, id, {
      dir,
      now: clock(),
      ...(decision === undefined ? {} : { decision }),
    })
    recorded.push({ id, events: run.events.length, violations: 0 })
  }

  return recorded
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const recorded = await record()
  for (const entry of recorded) {
    process.stdout.write(`  ${entry.id.padEnd(30)} ${String(entry.events).padStart(3)} events\n`)
  }
  process.stdout.write(`\nwrote ${recorded.length} traces to ${TRACES}\n`)
}
