import type { Action, Monitor, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import type { Policy, Violation, ViolationResult } from './policy.js'
import { decide, violationResult, violationsOf, ViolationError } from './policy.js'
import { gateFor } from './gate.js'
import type { TraceSource } from './trace.js'
import { createTraceSource } from './trace.js'

/**
 * The shape the guard needs from a tool.
 *
 * Structural rather than the imported `Tool` class, because the wrapper has to accept anything the agent would: a class
 * instance, a plain object literal, or a tool from another builder. The wrapper preserves whatever it was handed.
 */
export type GuardableTool = {
  readonly id?: string
  execute?: (...args: readonly never[]) => unknown
}

export type GuardDecision = {
  action: Action
  /** The candidate that was judged. It is committed only when the action is `observe`. */
  event: TraceEvent
  violations: readonly Violation[]
  verdicts: readonly VerdictEvent[]
}

export type GuardToolsOptions = {
  /** Supply one to share numbering with a workflow guard or a recorder; otherwise each call gets its own run. */
  source?: TraceSource
  /** Overrides the per-rule modes when present. */
  policy?: Policy
  /** Called for every event the guard commits, in commit order. */
  onEvent?: (event: TraceEvent) => void
  /** Called once per interception, including for calls that were refused and therefore never entered the trace. */
  onDecision?: (decision: GuardDecision) => void
}

type AnyExecute = (input: unknown, context: unknown) => Promise<unknown>

type ToolExecutionContext = {
  abortSignal?: AbortSignal
}

/** Clones preserving the prototype and every own property, so a wrapped `Tool` instance stays a `Tool` instance. */
function reclone<T extends object>(tool: T, execute: AnyExecute): T {
  const clone = Object.create(Object.getPrototypeOf(tool) as object) as T
  Object.defineProperties(clone, Object.getOwnPropertyDescriptors(tool))
  Object.defineProperty(clone, 'execute', {
    value: execute,
    enumerable: true,
    writable: true,
    configurable: true,
  })
  return clone
}

/**
 * Wraps each tool so the monitor sees the call before it runs and can stop it.
 *
 * The synchronicity constraint is the whole point: `peek` and the policy decision both complete before the tool body is
 * reached. `deny` returns a structured violation as the tool's own result, which lets the model read the reason and route
 * around it — asking for the approval it lacked — instead of the run dying. `abort` throws at the interception point.
 *
 * `suspend` is a workflow-step action; a tool guard has no run to pause, so it is treated as `deny` and the returned message
 * says the decision needs a human. Put such a rule behind `guardWorkflow` to get an actual suspension.
 *
 * A refused call is not committed to the trace. The call never happened, so letting it into the run's history would falsify
 * every property permanently on the first attempt — after which the guard would stop guarding, since a safety property that has
 * already failed reports no further change — and would spend call budgets and trip loop detection on work that never ran.
 * Refusals reach telemetry through `onDecision` instead.
 *
 * Interceptions are serialised per monitor while the tool bodies are not, so two concurrent calls cannot both judge the state
 * before either commits, and cannot draft the same sequence number. A policy that throws fails closed: the body does not run.
 */
export function guardTools<T extends Record<string, GuardableTool>>(
  monitor: Monitor,
  tools: T,
  options: GuardToolsOptions = {},
): T {
  const source = options.source ?? createTraceSource()
  const gate = gateFor(monitor)
  const commit = (event: TraceEvent) => {
    source.commit(event)
    monitor.step(event)
    options.onEvent?.(event)
  }

  const guarded: Record<string, GuardableTool> = {}

  for (const [key, tool] of Object.entries(tools)) {
    const name = tool.id ?? key
    const inner = tool.execute as AnyExecute | undefined

    const execute: AnyExecute = async (input, context) => {
      const decision = await gate(async () => {
        const candidate = source.toolCall(name, input)
        const verdicts = monitor.peek(candidate)
        const violations = violationsOf(verdicts)

        let action: Action
        try {
          action = await decide(options.policy, violations, {
            event: candidate,
            verdicts,
            site: 'tool',
            abortSignal: (context as ToolExecutionContext | undefined)?.abortSignal,
          })
        } catch (error) {
          options.onDecision?.({ action: 'abort', event: candidate, violations, verdicts })
          throw error
        }

        options.onDecision?.({ action, event: candidate, violations, verdicts })
        if (action === 'observe') commit(candidate)
        return { action, candidate, violations }
      })

      const { action, candidate, violations } = decision

      if (action === 'deny' || action === 'suspend') {
        const result: ViolationResult = violationResult(violations)
        return action === 'deny'
          ? result
          : { ...result, message: `${result.message}. A human decision is required before this can run.` }
      }

      if (action === 'abort') throw new ViolationError(violations, candidate)

      if (inner === undefined) return undefined

      const output = await inner(input, context)
      await gate(() => commit(source.toolResult(name, output)))
      return output
    }

    guarded[key] = reclone(tool, execute)
  }

  return guarded as T
}
