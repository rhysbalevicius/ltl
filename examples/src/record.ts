import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { violationMessage } from '@rhysbalevicius/ltl-mastra'
import type { GuardDecision } from '@rhysbalevicius/ltl-mastra'
import { runAgent } from './agent.js'
import { DEFINITIONS, definitionIdFor } from './definition.js'
import { AGENT_PLANS } from './plans.js'
import { buildSourceIndex, SOURCE_FILE } from './source.js'
import { SPEC } from './rules.js'
import { runWorkflow } from './workflow.js'
import type { WorkflowDecision } from './workflow.js'

export const TRACES = join(dirname(dirname(fileURLToPath(import.meta.url))), 'traces')

/** Bumped when the shape of `scenarios.json` changes, so a stale artifact is detectable rather than misread. */
export const SCENARIOS_FORMAT_VERSION = 1

export const SCENARIOS_FILE = 'scenarios.json'

/**
 * Timestamps are handed in rather than read from the clock.
 *
 * A recorded corpus is checked in, so a run that stamps wall-clock times would rewrite every file on every recording and make
 * the diff meaningless. Each run starts from the same instant and advances a second per event, which is enough for the demo
 * to show elapsed time and stable enough to commit.
 */
function clock(): () => number {
  let tick = 0
  return () => 1_754_400_000_000 + tick++ * 1_000
}

/**
 * What the guard did at an interception the trace cannot show.
 *
 * A refused call never happened, so it leaves no event — which is correct, and is why enforcement erases its own evidence.
 * The demo still has to be able to draw the moment, so the recorder keeps the decisions beside the artifacts. `seq` is the
 * position the refused event would have taken, which is the position of the next event that really did.
 */
export type RefusedCall = {
  seq: number
  action: string
  kind: string
  name?: string
  ruleIds: string[]
  message: string
}

export type Recorded = {
  id: string
  description: string
  events: number
  refused: readonly RefusedCall[]
}

function refusalsOf(decisions: readonly GuardDecision[]): RefusedCall[] {
  return decisions
    .filter((decision) => decision.action !== 'observe')
    .map((decision) => ({
      seq: decision.event.seq,
      action: decision.action,
      kind: decision.event.kind,
      ...(decision.event.name === undefined ? {} : { name: decision.event.name }),
      ruleIds: decision.violations.map((violation) => violation.rule.id),
      message: violationMessage(decision.violations),
    }))
}

const WORKFLOW_RUNS: readonly { id: string; description: string; decision?: WorkflowDecision }[] = [
  {
    id: 'workflow-approved',
    description: 'the human approves the restart, and the run finishes the incident',
    decision: 'approve',
  },
  {
    id: 'workflow-declined',
    description: 'the human declines, and the run bails naming the rule that stopped it',
    decision: 'decline',
  },
  {
    id: 'workflow-left-suspended',
    description: 'nobody answers, and the run is still waiting when the process ends',
  },
]

/** Runs every responder plan and every workflow variant, recording each as one JSONL trace. */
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
      description: plan.description,
      events: run.events.length,
      refused: refusalsOf(run.decisions),
    })
  }

  for (const variant of WORKFLOW_RUNS) {
    const run = await runWorkflow(SPEC, variant.id, {
      dir,
      now: clock(),
      ...(variant.decision === undefined ? {} : { decision: variant.decision }),
    })
    recorded.push({
      id: variant.id,
      description: variant.description,
      events: run.events.length,
      refused: refusalsOf(run.decisions),
    })
  }

  return recorded
}

/**
 * Writes the definitions the demo draws, and which one each recorded run belongs to.
 *
 * The verdict artifacts say what the rules concluded; this says what the run was moving through while they concluded it.
 * Keeping them separate means the demo reads the checker's real output rather than a bespoke bundle.
 */
export function writeScenarios(dir: string, runs: readonly Recorded[]): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, SCENARIOS_FILE)
  const document = {
    formatVersion: SCENARIOS_FORMAT_VERSION,
    definitions: DEFINITIONS,
    runs: runs.map((run) => ({
      id: run.id,
      definition: definitionIdFor(run.id),
      description: run.description,
      refused: run.refused,
    })),
  }
  writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`)
  return path
}

/**
 * Writes the scenario source the demo shows beside the graph, with every node located in it.
 *
 * Separate from the scenarios document because it is only wanted when a reader opens the code panel, and separate from the
 * verdict artifacts because the checker has no opinion about what the code looked like.
 */
export function writeSource(dir: string): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, SOURCE_FILE)
  writeFileSync(path, `${JSON.stringify(buildSourceIndex(), null, 2)}\n`)
  return path
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const recorded = await record()
  for (const entry of recorded) {
    process.stdout.write(`  ${entry.id.padEnd(30)} ${String(entry.events).padStart(3)} events\n`)
  }
  process.stdout.write(`\nwrote ${recorded.length} traces to ${TRACES}\n`)
}
