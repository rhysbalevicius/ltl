import { Mastra } from '@mastra/core'
import { InMemoryStore } from '@mastra/core/storage'
import { createStep, createWorkflow } from '@mastra/core/workflows'
import { createMonitor } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, RunOutcome, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import {
  createTraceSource,
  guardedStepIds,
  guardWorkflow,
  observeRun,
  VIOLATION_KEY,
} from '@rhysbalevicius/ltl-mastra'
import { createJsonlRecorder } from '@rhysbalevicius/ltl-mastra/testing'
import type { GuardDecision } from '@rhysbalevicius/ltl-mastra'
import { z } from 'zod'
import { createIncident } from './incident.js'
import type { Incident, Severity } from './incident.js'

export type WorkflowRun = {
  id: string
  events: readonly TraceEvent[]
  verdicts: readonly VerdictEvent[]
  decisions: readonly GuardDecision[]
  outcome: RunOutcome | undefined
  incident: Incident
  transcript: readonly string[]
  tracePath?: string
}

/** The maximum times the diagnostic step re-reads metrics before the run gives up on recovering by itself. */
export const DIAGNOSTIC_ATTEMPTS = 3

const state = z.object({
  service: z.string(),
  severity: z.number(),
  errorRate: z.number(),
  summary: z.string(),
  healthy: z.boolean(),
  attempts: z.number(),
})

const plan = z.object({ action: z.string(), reason: z.string() })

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
export function blockedResult(result: unknown): { ruleIds: string[] } | undefined {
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

export type Classifier = (incident: Incident) => Promise<Severity> | Severity

/**
 * Builds the incident-response workflow.
 *
 * The shape is the point: a straight run in, a diagnostic step that re-reads metrics until the service recovers, a branch on
 * severity, the production change, and the wrap-up. `classify` is the one place a model belongs, so it is a parameter — the
 * recorded corpus hands in a fixed answer and the live server hands in an agent.
 */
export function buildWorkflow(id: string, incident: Incident, classify: Classifier) {
  const ingestAlert = createStep({
    id: 'ingestAlert',
    inputSchema: z.object({ incidentId: z.string() }),
    outputSchema: state,
    execute: async () => ({
      service: incident.service,
      severity: incident.severity,
      errorRate: incident.errorRate,
      summary: incident.summary,
      healthy: incident.healthy,
      attempts: 0,
    }),
  })

  const classifySeverity = createStep({
    id: 'classifySeverity',
    inputSchema: state,
    outputSchema: state,
    execute: async ({ inputData }) => {
      const severity = await classify(incident)
      incident.severity = severity
      return { ...inputData, severity }
    },
  })

  const runDiagnostics = createStep({
    id: 'runDiagnostics',
    inputSchema: state,
    outputSchema: state,
    execute: async ({ inputData }) => {
      incident.metricsRead += 1
      return { ...inputData, errorRate: incident.errorRate, healthy: incident.healthy, attempts: inputData.attempts + 1 }
    },
  })

  const proposeRestart = createStep({
    id: 'proposeRestart',
    inputSchema: state,
    outputSchema: plan,
    execute: async ({ inputData }) => ({
      action: 'restart',
      reason: `error rate ${inputData.errorRate} after ${inputData.attempts} diagnostic reads`,
    }),
  })

  const proposeMonitor = createStep({
    id: 'proposeMonitor',
    inputSchema: state,
    outputSchema: plan,
    execute: async ({ inputData }) => ({
      action: 'monitor',
      reason: `severity ${inputData.severity} does not warrant a restart`,
    }),
  })

  const applyRemediation = createStep({
    id: 'applyRemediation',
    inputSchema: z.object({ proposeRestart: plan.optional(), proposeMonitor: plan.optional() }),
    outputSchema: z.object({ action: z.string(), restarted: z.boolean() }),
    execute: async ({ inputData }) => {
      const chosen = inputData.proposeRestart ?? inputData.proposeMonitor
      if (chosen?.action !== 'restart') return { action: chosen?.action ?? 'none', restarted: false }
      incident.restarts += 1
      incident.errorRate = 0.02
      incident.healthy = true
      return { action: 'restart', restarted: true }
    },
  })

  const postStatusUpdate = createStep({
    id: 'postStatusUpdate',
    inputSchema: z.object({ action: z.string(), restarted: z.boolean() }),
    outputSchema: z.object({ published: z.boolean() }),
    execute: async ({ inputData }) => {
      incident.statusPosts.push(
        inputData.restarted ? `${incident.service} restarted, error rate recovering` : `${incident.service} under observation`,
      )
      return { published: true }
    },
  })

  const closeIncident = createStep({
    id: 'closeIncident',
    inputSchema: z.object({ published: z.boolean() }),
    outputSchema: z.object({ closed: z.boolean() }),
    execute: async () => {
      incident.closed = true
      return { closed: true }
    },
  })

  const workflow = createWorkflow({
    id,
    inputSchema: z.object({ incidentId: z.string() }),
    outputSchema: z.object({ closed: z.boolean() }),
  })
    .then(ingestAlert)
    .then(classifySeverity)
    .dountil(runDiagnostics, async ({ inputData }) => inputData.healthy || inputData.attempts >= DIAGNOSTIC_ATTEMPTS)
    .branch([
      [async ({ inputData }) => inputData.severity === 1, proposeRestart],
      [async ({ inputData }) => inputData.severity !== 1, proposeMonitor],
    ])
    .then(applyRemediation)
    .then(postStatusUpdate)
    .then(closeIncident)
    .commit()

  // A suspension is only resumable if its snapshot was persisted, which is the point of routing through the engine's own primitive.
  new Mastra({ storage: new InMemoryStore(), workflows: { [id]: workflow }, logger: false })
  return workflow
}

export type WorkflowDecision = 'approve' | 'decline'

export type RunWorkflowOptions = {
  dir?: string
  now?: () => number
  /** What the human decides when the run pauses. Omitted, the run is left suspended unless `decide` is supplied. */
  decision?: WorkflowDecision
  /** Asked when the run pauses, for a human who is not in this process — the live demo's approve-or-decline. */
  decide?: (detail: { message: string; violations: { ruleId?: string }[] }) => Promise<WorkflowDecision>
  /** The severity the classification step settles on. Omitted, the incident's own severity stands. */
  severity?: Severity
  classify?: Classifier
  onEvent?: (event: TraceEvent) => void
  onVerdict?: (verdicts: readonly VerdictEvent[]) => void
  onDecision?: (decision: GuardDecision) => void
}

/**
 * Runs the incident-response workflow under the guards, pausing for a human when a rule says to.
 *
 * The pause is the engine's own suspension, so the run could be resumed by a different process minutes later; the recorded
 * corpus just resumes it immediately. What the human sends back is the violation they were shown plus a yes or no, which is
 * why declining can bail the run with the rule ids that stopped it rather than with a generic failure.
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
  const decisions: GuardDecision[] = []
  const transcript: string[] = []
  const incident = createIncident()
  if (options.severity !== undefined) incident.severity = options.severity

  const record = (event: TraceEvent) => {
    events.push(event)
    recorder?.record(event)
    options.onEvent?.(event)
  }

  const classify = options.classify ?? ((current: Incident) => current.severity)
  const workflow = guardWorkflow(monitor, buildWorkflow(id, incident, classify), {
    source,
    onEvent: record,
    onDecision: (decision) => {
      decisions.push(decision)
      options.onDecision?.(decision)
      options.onVerdict?.(decision.verdicts)
    },
  })
  const run = await workflow.createRun()
  const observation = observeRun(monitor, run, {
    source,
    guardedSteps: guardedStepIds(workflow),
    onEvent: record,
    onFinish: (_outcome, resolved) => {
      verdicts.push(...resolved)
      options.onVerdict?.(resolved)
    },
  })

  const started = await run.start({ inputData: { incidentId: incident.id } })
  observation.settle(started)

  if (started.status !== 'suspended') {
    transcript.push(`run ${started.status} without pausing`)
    return finish({ id, events, verdicts, decisions, outcome: observation.outcome, incident, transcript }, recorder?.path)
  }

  const detail = violationDetail(started)
  transcript.push(`paused for a human — ${detail.message}`)

  const answer = options.decision ?? (options.decide === undefined ? undefined : await options.decide(detail))
  if (answer === undefined) {
    transcript.push('left suspended')
    return finish({ id, events, verdicts, decisions, outcome: observation.outcome, incident, transcript }, recorder?.path)
  }

  const proceed = answer === 'approve'
  transcript.push(proceed ? 'human approved' : 'human declined')

  const resumed = await run.resume({
    step: 'applyRemediation',
    resumeData: { [VIOLATION_KEY]: detail, proceed },
  })
  observation.settle(resumed)

  const blocked = blockedResult(resumed)
  if (blocked === undefined) {
    transcript.push(`the step ran · ${incident.restarts} restart${incident.restarts === 1 ? '' : 's'}`)
  } else {
    // The engine reports a bailed run as a successful one, so what stopped it has to come from the step's own result.
    transcript.push(`the step did not run · stopped by ${blocked.ruleIds.join(', ')}`)
  }

  return finish({ id, events, verdicts, decisions, outcome: observation.outcome, incident, transcript }, recorder?.path)
}

function finish(run: Omit<WorkflowRun, 'tracePath'>, tracePath: string | undefined): WorkflowRun {
  return tracePath === undefined ? run : { ...run, tracePath }
}
