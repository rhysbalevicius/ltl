import type { Monitor, TraceEvent } from '@rhysbalevicius/ltl-core'
import type { GuardDecision } from './guard-tools.js'
import type { Policy, Violation, ViolationSummary } from './policy.js'
import { decide, summarize, violationMessage, violationsOf, ViolationError } from './policy.js'
import { widenSchema } from './schema.js'
import type { TraceSource } from './trace.js'
import { createTraceSource } from './trace.js'

/** The key the guard adds to a step's suspend and resume payloads. Chosen to be unmistakable in a stored snapshot. */
export const VIOLATION_KEY = '__violation'

export type ViolationDetail = {
  message: string
  violations: readonly ViolationSummary[]
}

export type ViolationSuspendPayload = { [VIOLATION_KEY]: ViolationDetail }

/** What a human sends back: the violation they were shown, and whether the step may run anyway. */
export type ViolationResumePayload = { [VIOLATION_KEY]: ViolationDetail; proceed: boolean }

export type BlockedResult = {
  blocked: true
  ruleIds: readonly string[]
  message: string
  violations: readonly ViolationSummary[]
}

export type GuardableStep = {
  readonly id: string
  execute: (...args: readonly never[]) => unknown
  suspendSchema?: unknown
  resumeSchema?: unknown
}

export type GuardWorkflowOptions = {
  source?: TraceSource
  policy?: Policy
  onEvent?: (event: TraceEvent) => void
  onDecision?: (decision: GuardDecision) => void
}

type StepExecuteParams = {
  inputData: unknown
  resumeData?: unknown
  suspend: (payload: unknown) => unknown
  bail: (result: unknown) => unknown
  abort?: () => void
  abortSignal?: AbortSignal
}

type AnyExecute = (params: StepExecuteParams) => Promise<unknown>

const SUSPEND_VARIANT: Record<string, unknown> = {
  type: 'object',
  properties: {
    [VIOLATION_KEY]: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        violations: { type: 'array', items: { type: 'object' } },
      },
      required: ['message', 'violations'],
    },
  },
  required: [VIOLATION_KEY],
}

const RESUME_VARIANT: Record<string, unknown> = {
  type: 'object',
  properties: {
    [VIOLATION_KEY]: SUSPEND_VARIANT['properties'] as Record<string, unknown>,
    proceed: { type: 'boolean', description: 'Whether the step may run despite the violation.' },
  },
  required: [VIOLATION_KEY, 'proceed'],
}

function violationDetail(violations: readonly Violation[]): ViolationDetail {
  return { message: violationMessage(violations), violations: summarize(violations) }
}

function isViolationResume(value: unknown): value is ViolationResumePayload {
  return typeof value === 'object' && value !== null && VIOLATION_KEY in value
}

function blockedResult(detail: ViolationDetail): BlockedResult {
  return {
    blocked: true,
    ruleIds: detail.violations.map((violation) => violation.ruleId),
    message: detail.message,
    violations: detail.violations,
  }
}

function reclone<T extends object>(step: T, patch: Record<string, unknown>): T {
  const clone = Object.create(Object.getPrototypeOf(step) as object) as T
  Object.defineProperties(clone, Object.getOwnPropertyDescriptors(step))
  for (const [key, value] of Object.entries(patch)) {
    Object.defineProperty(clone, key, { value, enumerable: true, writable: true, configurable: true })
  }
  return clone
}

/**
 * Wraps one step so a violation can pause the run for a human instead of being logged after the fact.
 *
 * Suspension goes through the workflow engine's own primitive, so the pause survives a process restart the same way any other
 * suspension does — the guard inherits that durability rather than reinventing it. The step's suspend and resume schemas are
 * widened to admit the violation variant alongside whatever the step already declared.
 *
 * Resuming with `proceed: false` bails the workflow with the rule ids that blocked it. Resuming with `proceed: true` runs the
 * step and commits the start event, so the trace records that a human authorised a violation rather than hiding it.
 */
export function guardStep<T extends GuardableStep>(
  monitor: Monitor,
  step: T,
  options: GuardWorkflowOptions = {},
): T {
  const source = options.source ?? createTraceSource()
  const inner = step.execute as unknown as AnyExecute
  const commit = (event: TraceEvent) => {
    source.commit(event)
    monitor.step(event)
    options.onEvent?.(event)
  }

  const runInner = async (params: StepExecuteParams): Promise<unknown> => {
    const output = await inner(params)
    commit(source.stepFinish(step.id, output))
    return output
  }

  const execute = async (params: StepExecuteParams): Promise<unknown> => {
    // A resume is a run-level fact no wrapper other than this one is positioned to see, and the human-approval preset reads it.
    if (params.resumeData !== undefined) commit(source.lifecycle('run.resume', { step: step.id }))

    if (isViolationResume(params.resumeData)) {
      const detail = params.resumeData[VIOLATION_KEY]
      if (params.resumeData.proceed !== true) return params.bail(blockedResult(detail))
      commit(source.stepStart(step.id, params.inputData))
      return runInner(params)
    }

    if (params.resumeData !== undefined) {
      commit(source.stepStart(step.id, params.inputData))
      return runInner(params)
    }

    const candidate = source.stepStart(step.id, params.inputData)
    const verdicts = monitor.peek(candidate)
    const violations = violationsOf(verdicts)
    const action = await decide(options.policy, violations, {
      event: candidate,
      verdicts,
      site: 'step',
      ...(params.abortSignal === undefined ? {} : { abortSignal: params.abortSignal }),
    })

    options.onDecision?.({ action, event: candidate, violations, verdicts })

    if (action === 'suspend') {
      // Emitted here rather than read off the run stream: the guard is the only thing that knows the pause is about to happen.
      commit(source.lifecycle('run.suspend', { step: step.id }))
      const payload: ViolationSuspendPayload = { [VIOLATION_KEY]: violationDetail(violations) }
      return params.suspend(payload)
    }

    if (action === 'deny') return params.bail(blockedResult(violationDetail(violations)))

    if (action === 'abort') {
      params.abort?.()
      throw new ViolationError(violations, candidate)
    }

    commit(candidate)
    return runInner(params)
  }

  return reclone(step, {
    execute,
    suspendSchema: widenSchema(step.suspendSchema, SUSPEND_VARIANT),
    resumeSchema: widenSchema(step.resumeSchema, RESUME_VARIANT),
  })
}

export type GuardableWorkflow = {
  steps: Record<string, GuardableStep>
  readonly stepGraph?: readonly unknown[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isStep(value: unknown): value is GuardableStep {
  return isRecord(value) && typeof value['id'] === 'string' && typeof value['execute'] === 'function'
}

/** Rewrites the step references inside a composed graph, descending through parallel, conditional, loop, and foreach entries. */
function rewriteGraph(entries: readonly unknown[], guard: (step: GuardableStep) => GuardableStep): void {
  for (const entry of entries) {
    if (!isRecord(entry)) continue

    if (entry['type'] === 'step' && isStep(entry['step'])) {
      entry['step'] = guard(entry['step'])
      continue
    }

    const nested = entry['steps']
    if (Array.isArray(nested)) {
      rewriteGraph(nested, guard)
      continue
    }

    if (isRecord(entry['step'])) rewriteGraph([entry['step']], guard)
  }
}

/**
 * Guards every step a workflow declares, including the ones already composed into its execution graph.
 *
 * A committed workflow holds direct references to its steps in that graph, so replacing entries in the step map alone would
 * leave the engine running the originals. Both are rewritten, and a step reached twice is guarded once, so the map and the
 * graph keep pointing at the same object. The same workflow instance comes back; guard it before starting a run.
 */
export function guardWorkflow<T extends GuardableWorkflow>(
  monitor: Monitor,
  workflow: T,
  options: GuardWorkflowOptions = {},
): T {
  const source = options.source ?? createTraceSource()
  const guarded = new Map<GuardableStep, GuardableStep>()

  const guard = (step: GuardableStep): GuardableStep => {
    const existing = guarded.get(step)
    if (existing !== undefined) return existing
    const wrapped = guardStep(monitor, step, { ...options, source })
    guarded.set(step, wrapped)
    guarded.set(wrapped, wrapped)
    return wrapped
  }

  for (const [id, step] of Object.entries(workflow.steps)) {
    workflow.steps[id] = guard(step)
  }

  if (Array.isArray(workflow.stepGraph)) rewriteGraph(workflow.stepGraph, guard)

  return workflow
}
