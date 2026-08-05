import type { Monitor, RunOutcome, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import type { TraceSource } from './trace.js'
import { createTraceSource } from './trace.js'

/**
 * The observer reads run lifecycle through `watch`, which is the only way to attach before a run starts — `stream` starts it.
 * The method is marked internal in the current package, so this is a contained bet: the guards emit every tool and step event
 * themselves, and if `watch` disappears only the run-level suspend, resume, and finish markers are lost.
 */
type WatchableRun = {
  runId?: string
  watch?: (callback: (event: unknown) => void) => (() => void) | void
}

export type ObserveRunOptions = {
  source?: TraceSource
  /** Step ids the guards already emit for; the observer stays out of their way. */
  guardedSteps?: Iterable<string>
  onEvent?: (event: TraceEvent) => void
  /** Fires once, when a terminal run status arrives, with the verdicts `finish` produced. */
  onFinish?: (outcome: RunOutcome, verdicts: readonly VerdictEvent[]) => void
}

export interface RunObservation {
  readonly events: readonly TraceEvent[]
  readonly outcome: RunOutcome | undefined
  /**
   * Closes the run from its own result.
   *
   * `watch` delivers step chunks only in the current package — the workflow lifecycle chunks arrive on `stream`, which cannot
   * be attached before the run starts. The result of `start` or `resume` carries the status, so the caller hands it over.
   */
  settle(result: unknown): RunOutcome | undefined
  /** Detaches the watcher without resolving the run. */
  stop(): void
}

const TERMINAL: Readonly<Record<string, RunOutcome>> = {
  success: 'completed',
  failed: 'errored',
  canceled: 'canceled',
  bailed: 'canceled',
  tripwire: 'canceled',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stepIdOf(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined
  for (const key of ['id', 'stepName', 'stepId', 'name']) {
    const value = payload[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

function statusOf(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined
  for (const key of ['workflowStatus', 'status']) {
    const value = payload[key]
    if (typeof value === 'string') return value
  }
  return undefined
}

/**
 * Fills the gaps the guards leave: run suspension, resumption, and completion, plus the boundaries of unguarded steps.
 *
 * Guarded tools and steps emit their own events at wrap time, which is robust to the stream's shape changing underneath. The
 * observer only adds what no wrapper is positioned to see, and calls `finish` once a terminal status arrives so end-of-run
 * resolution is outcome-sensitive.
 */
export function observeRun(monitor: Monitor, run: unknown, options: ObserveRunOptions = {}): RunObservation {
  const source = options.source ?? createTraceSource({ runId: (run as WatchableRun).runId ?? undefined })
  const guarded = new Set(options.guardedSteps ?? [])
  const events: TraceEvent[] = []
  let outcome: RunOutcome | undefined
  let detach: (() => void) | undefined

  const commit = (event: TraceEvent) => {
    source.commit(event)
    monitor.step(event)
    events.push(event)
    options.onEvent?.(event)
  }

  const settle = (status: string): RunOutcome | undefined => {
    const resolved = TERMINAL[status]
    if (resolved === undefined || outcome !== undefined) return outcome
    outcome = resolved
    commit(source.lifecycle('run.finish', { status }))
    options.onFinish?.(resolved, monitor.finish(resolved))
    detach?.()
    return resolved
  }

  const handle = (chunk: unknown) => {
    if (!isRecord(chunk)) return
    const type = chunk['type']
    if (typeof type !== 'string') return
    const payload = chunk['payload']

    if (type === 'workflow-step-suspended' || type === 'workflow-execution-suspended') {
      // A guarded step announces its own pause, because it is the thing that decided to pause.
      const id = stepIdOf(payload)
      if (id === undefined || !guarded.has(id)) commit(source.lifecycle('run.suspend', { step: id }))
      return
    }

    if (type === 'workflow-canceled') {
      settle('canceled')
      return
    }

    if (type === 'workflow-finish' || type === 'workflow-execution-end') {
      const status = statusOf(payload)
      if (status !== undefined) settle(status)
      return
    }

    if (type === 'workflow-step-start' || type === 'step-start') {
      const id = stepIdOf(payload)
      if (id !== undefined && !guarded.has(id)) commit(source.stepStart(id, payload))
      return
    }

    if (type === 'workflow-step-result' || type === 'workflow-step-finish' || type === 'step-finish') {
      const id = stepIdOf(payload)
      if (id !== undefined && !guarded.has(id)) commit(source.stepFinish(id, payload))
    }
  }

  const watchable = run as WatchableRun
  if (typeof watchable.watch === 'function') {
    detach = watchable.watch(handle) ?? undefined
  }

  return {
    events,
    get outcome() {
      return outcome
    },
    settle: (result) => {
      const status = statusOf(result)
      return status === undefined ? outcome : settle(status)
    },
    stop: () => detach?.(),
  }
}

export type GuardedStepSource = { steps?: Record<string, unknown> }

/** The step ids a guarded workflow already emits for, so an observer can be told to leave them alone. */
export function guardedStepIds(workflow: GuardedStepSource): string[] {
  return Object.keys(workflow.steps ?? {})
}
