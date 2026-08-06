import {
  createTraceSource,
  guardTools,
  observeRun,
} from '@rhysbalevicius/ltl-mastra'
import { createJsonlRecorder } from '@rhysbalevicius/ltl-mastra/testing'
import type { GuardDecision, ViolationResult } from '@rhysbalevicius/ltl-mastra'
import { createMonitor } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, RunOutcome, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import { createIncident } from './incident.js'
import type { Incident } from './incident.js'
import { createTools } from './tools.js'

export type Call = { tool: string; input: Record<string, unknown> }

/**
 * A step in the responder's plan.
 *
 * `recover` is what it does when a guard hands it a violation instead of a result. Reading the block and doing the missing
 * work is exactly the behaviour `deny` exists to produce, so the plan states it as a function of the violation rather than as
 * a fixed sequence.
 */
export type Intent = Call & {
  recover?: (blocked: ViolationResult) => readonly Call[]
}

export type Plan = {
  id: string
  description: string
  intents: readonly Intent[]
  /** How the run ends, which decides whether an obligation still open is a violation or merely unresolved. */
  outcome?: RunOutcome
  /** A rule set of this plan's own, for showing what a mode change would have caught. */
  spec?: MonitorSpec
}

export type AgentRun = {
  id: string
  events: readonly TraceEvent[]
  verdicts: readonly VerdictEvent[]
  decisions: readonly GuardDecision[]
  incident: Incident
  /** What the responder saw come back, in order. */
  transcript: readonly string[]
  tracePath?: string
}

type Executable = (input: unknown, context: unknown) => Promise<unknown>

function isBlocked(value: unknown): value is ViolationResult {
  return typeof value === 'object' && value !== null && (value as { blocked?: unknown }).blocked === true
}

export type RunAgentOptions = {
  /** Directory to record the trace into. Omitted, the run is held in memory only. */
  dir?: string
  now?: () => number
  onEvent?: (event: TraceEvent) => void
  onDecision?: (decision: GuardDecision) => void
}

/**
 * Runs one scripted responder against the guarded tools.
 *
 * The plan is fixed rather than chosen by a model, so the recorded corpus is the same every time it is replayed and needs no
 * credentials to produce. What is not scripted is the reaction: the responder reads whatever the guard hands back and decides
 * from that, which is the part a model would do and the part the guard is here to make possible.
 */
export async function runAgent(
  spec: MonitorSpec,
  plan: Plan,
  options: RunAgentOptions = {},
): Promise<AgentRun> {
  const monitor = createMonitor(plan.spec ?? spec)
  const source = createTraceSource({ runId: `run-${plan.id}`, ...(options.now === undefined ? {} : { now: options.now }) })
  const recorder = options.dir === undefined ? undefined : createJsonlRecorder({ dir: options.dir, runId: plan.id })

  const events: TraceEvent[] = []
  const verdicts: VerdictEvent[] = []
  const decisions: GuardDecision[] = []
  const transcript: string[] = []

  const incident = createIncident()

  const record = (event: TraceEvent) => {
    events.push(event)
    recorder?.record(event)
    options.onEvent?.(event)
  }

  const tools = guardTools(monitor, createTools(incident), {
    source,
    onEvent: record,
    onDecision: (decision) => {
      decisions.push(decision)
      options.onDecision?.(decision)
    },
  })

  // The observer closes the run; a tool-only responder has no workflow engine to announce its own ending.
  const observation = observeRun(monitor, {}, {
    source,
    onEvent: record,
    onFinish: (_outcome, resolved) => verdicts.push(...resolved),
  })

  const pending: Call[] = [...plan.intents]

  while (pending.length > 0) {
    const call = pending.shift() as Intent

    const tool = (tools as Record<string, { execute?: unknown } | undefined>)[call.tool]
    if (tool === undefined) throw new Error(`${plan.id}: no tool named ${call.tool}`)

    let result: unknown
    try {
      result = await (tool.execute as Executable)(call.input, {})
    } catch (error) {
      // The call happened and no result followed, which is precisely what a response rule is watching for.
      transcript.push(`! ${call.tool} threw — ${error instanceof Error ? error.message : String(error)}`)
      continue
    }

    if (isBlocked(result)) {
      transcript.push(`✕ ${call.tool} blocked — ${result.message}`)
      const recovery = call.recover?.(result) ?? []
      if (recovery.length > 0) {
        transcript.push(`  → ${recovery.map((next) => next.tool).join(', then ')}`)
        pending.unshift(...recovery)
      }
      continue
    }

    transcript.push(`✓ ${call.tool} ${JSON.stringify(result)}`)
  }

  const outcome = plan.outcome ?? 'completed'
  if (outcome === 'canceled') {
    // A canceled run leaves no closing event, which is what makes an obligation it never met unresolved rather than broken.
    verdicts.push(...monitor.finish(outcome))
  } else {
    observation.settle({ status: outcome === 'completed' ? 'success' : 'failed' })
  }

  const run: AgentRun = {
    id: plan.id,
    events,
    verdicts,
    decisions,
    incident,
    transcript,
  }
  return recorder === undefined ? run : { ...run, tracePath: recorder.path }
}
