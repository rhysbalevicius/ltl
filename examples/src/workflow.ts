import { Mastra } from '@mastra/core'
import { InMemoryStore } from '@mastra/core/storage'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { createMonitor } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, RunOutcome, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import {
  createJsonlRecorder,
  createTraceSource,
  guardedStepIds,
  guardWorkflow,
  observeRun,
  VIOLATION_KEY,
} from '@rhysbalevicius/ltl-mastra'
import { z } from 'zod'
import { createLedger } from './tools.js'
import type { Ledger } from './tools.js'

export type WorkflowRun = {
  id: string
  events: readonly TraceEvent[]
  verdicts: readonly VerdictEvent[]
  outcome: RunOutcome | undefined
  ledger: Ledger
  transcript: readonly string[]
  tracePath?: string
}

/** What the human was shown when the run paused, dug out of whatever shape the engine reported the suspension in. */
export function violationDetail(result: unknown): { message: string; violations: { ruleId?: string }[] } {
  const seen = new Set<unknown>()
  const walk = (value: unknown): { message: string; violations: { ruleId?: string }[] } | undefined => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return undefined
    seen.add(value)
    const record = value as Record<string, unknown>
    const detail = record[VIOLATION_KEY]
    if (typeof detail === 'object' && detail !== null && 'message' in detail) {
      return detail as { message: string; violations: { ruleId?: string }[] }
    }
    for (const child of Object.values(record)) {
      const found = walk(child)
      if (found !== undefined) return found
    }
    return undefined
  }
  const found = walk(result)
  if (found === undefined) throw new Error('the run paused without saying what blocked it')
  return found
}

/** The result a declined step bails with, which names the rules that stopped it. */
function blockedResult(result: unknown): { ruleIds: string[] } | undefined {
  const seen = new Set<unknown>()
  const walk = (value: unknown): { ruleIds: string[] } | undefined => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return undefined
    seen.add(value)
    const record = value as Record<string, unknown>
    if (record['blocked'] === true && Array.isArray(record['ruleIds'])) {
      return { ruleIds: record['ruleIds'] as string[] }
    }
    for (const child of Object.values(record)) {
      const found = walk(child)
      if (found !== undefined) return found
    }
    return undefined
  }
  return walk(result)
}

function buildWorkflow(id: string, ledger: Ledger) {
  const gatherBalance = createStep({
    id: 'gatherBalance',
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ amount: z.number(), balance: z.number() }),
    execute: async ({ inputData }) => ({ amount: inputData.amount, balance: ledger.balance }),
  })

  const transferFunds = createStep({
    id: 'transferFunds',
    inputSchema: z.object({ amount: z.number(), balance: z.number() }),
    outputSchema: z.object({ transferred: z.number() }),
    execute: async ({ inputData }) => {
      ledger.balance -= inputData.amount
      ledger.transferred += inputData.amount
      return { transferred: inputData.amount }
    },
  })

  const workflow = createWorkflow({
    id,
    inputSchema: z.object({ amount: z.number() }),
    outputSchema: z.object({ transferred: z.number() }),
  })
    .then(gatherBalance)
    .then(transferFunds)
    .commit()

  // A suspension is only resumable if its snapshot was persisted, which is the point of routing through the engine's own primitive.
  new Mastra({ storage: new InMemoryStore(), workflows: { [id]: workflow }, logger: false })
  return workflow
}

export type WorkflowDecision = 'approve' | 'decline'

export type RunWorkflowOptions = {
  dir?: string
  now?: () => number
  /** What the human decides when the run pauses. Omitted, the run is left suspended. */
  decision?: WorkflowDecision
}

/**
 * Runs the treasury workflow under the guards, pausing for a human when a rule says to.
 *
 * The pause is the engine's own suspension, so the run could be resumed by a different process minutes later; the demo just
 * resumes it immediately. What the human sends back is the violation they were shown plus a yes or no, which is why declining
 * can bail the run with the rule ids that stopped it rather than with a generic failure.
 */
export async function runWorkflow(
  spec: MonitorSpec,
  id: string,
  options: RunWorkflowOptions = {},
): Promise<WorkflowRun> {
  const monitor = createMonitor(spec)
  const source = createTraceSource({ runId: `run-${id}`, ...(options.now === undefined ? {} : { now: options.now }) })
  const recorder = options.dir === undefined ? undefined : createJsonlRecorder({ dir: options.dir, runId: id })

  const events: TraceEvent[] = []
  const verdicts: VerdictEvent[] = []
  const transcript: string[] = []
  const ledger = createLedger()

  const record = (event: TraceEvent) => {
    events.push(event)
    recorder?.record(event)
  }

  const workflow = guardWorkflow(monitor, buildWorkflow(id, ledger), { source, onEvent: record })
  const run = await workflow.createRun()
  const observation = observeRun(monitor, run, {
    source,
    guardedSteps: guardedStepIds(workflow),
    onEvent: record,
    onFinish: (_outcome, resolved) => verdicts.push(...resolved),
  })

  const started = await run.start({ inputData: { amount: 4_000 } })
  observation.settle(started)

  if (started.status !== 'suspended') {
    transcript.push(`run ${started.status} without pausing`)
    return finish({ id, events, verdicts, outcome: observation.outcome, ledger, transcript }, recorder?.path)
  }

  const detail = violationDetail(started)
  transcript.push(`⏸ paused for a human — ${detail.message}`)

  if (options.decision === undefined) {
    transcript.push('  (left suspended)')
    return finish({ id, events, verdicts, outcome: observation.outcome, ledger, transcript }, recorder?.path)
  }

  const proceed = options.decision === 'approve'
  transcript.push(proceed ? '  human approved' : '  human declined')

  const resumed = await run.resume({
    step: 'transferFunds',
    resumeData: { [VIOLATION_KEY]: detail, proceed },
  })
  observation.settle(resumed)

  const blocked = blockedResult(resumed)
  if (blocked === undefined) {
    transcript.push(`  the step ran · ${ledger.transferred} transferred`)
  } else {
    // The engine reports a bailed run as a successful one, so what stopped it has to come from the step's own result.
    transcript.push(`  the step did not run · stopped by ${blocked.ruleIds.join(', ')}`)
  }

  return finish({ id, events, verdicts, outcome: observation.outcome, ledger, transcript }, recorder?.path)
}

function finish(run: Omit<WorkflowRun, 'tracePath'>, tracePath: string | undefined): WorkflowRun {
  return tracePath === undefined ? run : { ...run, tracePath }
}
