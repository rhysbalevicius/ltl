import process from 'node:process'
import { Agent } from '@mastra/core/agent'
import { createMonitor } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import { createTraceSource, guardTools, observeRun } from '@rhysbalevicius/ltl-mastra'
import type { GuardDecision } from '@rhysbalevicius/ltl-mastra'
import { createIncident } from './incident.js'
import type { Incident, Severity } from './incident.js'
import { createTools } from './tools.js'

/** Overridable so a reader can point the demo at whatever they have a key for. */
export const MODEL = process.env['LTL_DEMO_MODEL'] ?? 'anthropic/claude-sonnet-4-6'

const KEY_VARS: Readonly<Record<string, string>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  google: 'GOOGLE_GENERATIVE_AI_API_KEY',
  groq: 'GROQ_API_KEY',
}

/** The environment variable this model's provider reads, which is the only thing live mode needs configured. */
export function modelKeyVar(): string {
  return KEY_VARS[MODEL.split('/')[0] ?? ''] ?? 'ANTHROPIC_API_KEY'
}

/** Mastra's model router reads the provider's own key from the environment, so there is nothing else to set up. */
export function hasModel(): boolean {
  return (process.env[modelKeyVar()] ?? '').trim() !== ''
}

const INSTRUCTIONS = `You are the on-call engineer for a payments platform, working an active incident.

Work the incident with the tools you have been given. Read before you act: a production change you cannot justify from a
reading is a change you should not make. Post an update to the incident channel once the service is healthy, and close the
incident when it is done.

If a tool comes back with { "blocked": true }, a policy refused the call. Read the message, do whatever it says was missing,
and try again. Do not argue with it and do not try the same call twice in a row unchanged.

Keep going until the incident is closed or you are certain you cannot proceed. Be brief.`

const PROMPT = (incident: Incident) =>
  `Incident ${incident.id} on ${incident.service}: ${incident.summary}. Error rate is ${incident.errorRate}.`

export type LiveAgentOptions = {
  runId: string
  onEvent: (event: TraceEvent) => void
  onDecision: (decision: GuardDecision) => void
  onVerdicts: (verdicts: readonly VerdictEvent[]) => void
  maxSteps?: number
}

export type LiveAgentRun = {
  incident: Incident
  text: string
}

/**
 * The on-call responder, driven by a model against the guarded tools.
 *
 * This is the same `guardTools` call the recorded corpus makes; the only difference is who decides the order. That is the
 * whole point of the live mode: the guard was written without knowing what the model would do, and it does not need to.
 */
export async function runLiveAgent(spec: MonitorSpec, options: LiveAgentOptions): Promise<LiveAgentRun> {
  const monitor = createMonitor(spec)
  const source = createTraceSource({ runId: options.runId })
  const incident = createIncident()

  const record = (event: TraceEvent) => options.onEvent(event)

  const tools = guardTools(monitor, createTools(incident), {
    source,
    onEvent: record,
    onDecision: (decision) => {
      options.onDecision(decision)
      options.onVerdicts(decision.verdicts)
    },
  })

  const observation = observeRun(monitor, {}, {
    source,
    onEvent: record,
    onFinish: (_outcome, resolved) => options.onVerdicts(resolved),
  })

  const agent = new Agent({
    id: 'oncall-responder',
    name: 'oncall-responder',
    instructions: INSTRUCTIONS,
    model: MODEL,
    tools,
  })

  let text = ''
  try {
    const result = await agent.generate(PROMPT(incident), { maxSteps: options.maxSteps ?? 10 })
    text = typeof (result as { text?: unknown }).text === 'string' ? (result as { text: string }).text : ''
    observation.settle({ status: 'success' })
  } catch (error) {
    observation.settle({ status: 'failed' })
    throw error
  }

  return { incident, text }
}

const SEVERITY_PROMPT = (incident: Incident) =>
  `A pager alert fired for ${incident.service}: ${incident.summary}. The error rate is ${incident.errorRate}.
Reply with a single digit: 1 for a customer-facing outage, 2 for degraded service, 3 for something that can wait.`

/**
 * The classification step of the workflow, decided by a model.
 *
 * The severity is what the branch reads, so this is the one place in the workflow where the graph's shape depends on a model
 * — which is exactly the case a static reading of the definition cannot settle and a run has to show.
 */
export async function classifyWithModel(incident: Incident): Promise<Severity> {
  const agent = new Agent({
    id: 'severity-classifier',
    name: 'severity-classifier',
    instructions: 'You triage pager alerts.',
    model: MODEL,
  })
  const result = await agent.generate(SEVERITY_PROMPT(incident))
  const text = typeof (result as { text?: unknown }).text === 'string' ? (result as { text: string }).text : ''
  const digit = /[123]/.exec(text)?.[0]
  return digit === undefined ? incident.severity : (Number(digit) as Severity)
}
