import type { AutomatonVerdict, RunOutcome } from './automaton.js'
import type { TraceEvent } from './event.js'
import type { Action } from './verdict.js'
import { idOf } from './ref.js'
import type { Ref } from './ref.js'

/**
 * A built-in property that counts or compares across events, which the propositional layer cannot express.
 *
 * A check exposes exactly the interface a compiled rule does, so the monitor, the reports, and the viewer cannot tell the two
 * apart. State must be plain data: the monitor's transition stays pure and its state stays comparable.
 */
export type Check = {
  id: string
  description: string
  mode?: Action
  label: string
  /**
   * The tool this check is scoped to, when it is scoped to one.
   *
   * Carried rather than left inside the closure so a rule set can be read: `lintNames` cross-references what a spec names
   * against what actually exists, and a check whose subject is only recoverable by parsing its label is not readable.
   */
  tool?: string
  initial: unknown
  step(state: unknown, event: TraceEvent): { state: unknown; verdict: AutomatonVerdict }
  resolve(state: unknown, outcome: RunOutcome): AutomatonVerdict
}

export type CheckOptions = {
  id?: string
  description?: string
  mode?: Action
}

export type LoopOptions = CheckOptions & { tool?: Ref; n: number }
export type DuplicateCallOptions = CheckOptions & { tool?: Ref; window: number }
export type CallBudgetOptions = CheckOptions & { tool?: Ref; max: number }

type Violable = { violated: boolean }

type Definition<S extends Violable> = {
  family: string
  parts: readonly string[]
  label: string
  description: string
  options: CheckOptions
  tool?: string
  initial: S
  step(state: S, event: TraceEvent): S
  cause?(state: S, event: TraceEvent): TraceEvent
}

/** Stable stringification with sorted keys, so two payloads that differ only in key order share a signature. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined'
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`
}

/**
 * Identity of a call for repetition purposes: the tool name plus the hash an adapter attached, or a canonical rendering of the
 * payload when a trace was recorded without one.
 */
export function callSignature(event: TraceEvent): string {
  const attached = event.meta?.['payloadHash']
  const digest = typeof attached === 'string' ? attached : canonical(event.payload)
  return `${event.name ?? ''}#${digest}`
}

function isCall(event: TraceEvent, tool: string | undefined): boolean {
  return event.kind === 'tool.call' && (tool === undefined || event.name === tool)
}

function slug(part: string): string {
  return part.replace(/[^A-Za-z0-9_.]+/g, '-').replace(/^-+|-+$/g, '')
}

function define<S extends Violable>(definition: Definition<S>): Check {
  const { options } = definition
  const check: Check = {
    id: options.id ?? `CHECK/${definition.family}/${definition.parts.map(slug).join('/')}`,
    description: options.description ?? definition.description,
    label: definition.label,
    ...(definition.tool === undefined ? {} : { tool: definition.tool }),
    initial: definition.initial,
    step: (state, event) => {
      const previous = state as S
      if (previous.violated) return { state: previous, verdict: { status: 'violated' } }

      const next = definition.step(previous, event)
      if (!next.violated) return { state: next, verdict: { status: 'satisfied' } }

      return {
        state: next,
        verdict: {
          status: 'violated',
          cause: { event: definition.cause?.(previous, event) ?? event, subformula: definition.label },
        },
      }
    },
    resolve: (state) => ({ status: (state as S).violated ? 'violated' : 'satisfied' }),
  }
  return options.mode === undefined ? check : { ...check, mode: options.mode }
}

type LoopState = Violable & { signature: string | null; streak: number }
type DuplicateState = Violable & { tick: number; recent: readonly (readonly [tick: number, signature: string])[] }
type BudgetState = Violable & { calls: number }

/**
 * The native checks: relational and counting properties, shipped as built-ins rather than unrolled into fixed-length formulas.
 *
 * Each is documented as sugar that parametric temporal logic would subsume; until then, counting is no more propositional than
 * loop detection, and unrolling a bound of twenty into twenty subformulas buys nothing.
 */
export const Checks = {
  /**
   * The same call, with the same arguments, repeated `n` times in a row.
   *
   * Only tool calls are examined, so an intervening result does not break the streak; naming a `tool` narrows the check to that
   * tool's calls and ignores everything else.
   */
  loop: (options: LoopOptions): Check => {
    const { n } = options
    const tool = options.tool === undefined ? undefined : idOf(options.tool)
    return define<LoopState>({
      family: 'loop',
      parts: tool === undefined ? [String(n)] : [tool, String(n)],
      ...(tool === undefined ? {} : { tool }),
      label: tool === undefined ? `loop(n=${n})` : `loop(${tool}, n=${n})`,
      description:
        tool === undefined
          ? `no tool call repeats identically ${n} times in a row`
          : `${tool} does not repeat identically ${n} times in a row`,
      options,
      initial: { signature: null, streak: 0, violated: false },
      step: (state, event) => {
        if (!isCall(event, tool)) return state
        const signature = callSignature(event)
        const streak = signature === state.signature ? state.streak + 1 : 1
        return { signature, streak, violated: streak >= n }
      },
    })
  },

  /**
   * The same call, with the same arguments, seen twice within `window` events of each other.
   *
   * The bound is inclusive, matching how `eventually` reads its own window: at `window: 3`, a repeat three events later counts
   * and one four events later does not.
   */
  duplicateCall: (options: DuplicateCallOptions): Check => {
    const { window } = options
    const tool = options.tool === undefined ? undefined : idOf(options.tool)
    return define<DuplicateState>({
      family: 'duplicate-call',
      parts: tool === undefined ? [String(window)] : [tool, String(window)],
      ...(tool === undefined ? {} : { tool }),
      label: tool === undefined ? `duplicateCall(window=${window})` : `duplicateCall(${tool}, window=${window})`,
      description:
        tool === undefined
          ? `no tool call repeats identically within ${window} events`
          : `${tool} does not repeat identically within ${window} events`,
      options,
      initial: { tick: 0, recent: [], violated: false },
      step: (state, event) => {
        const tick = state.tick + 1
        if (!isCall(event, tool)) return { ...state, tick }

        const signature = callSignature(event)
        const live = state.recent.filter(([seen]) => state.tick - seen <= window)
        const repeated = live.some(([, previous]) => previous === signature)
        return { tick, recent: [...live, [state.tick, signature] as const], violated: repeated }
      },
    })
  },

  /** More than `max` calls in a single run; the budget is exceeded by the call after the last one it allows. */
  callBudget: (options: CallBudgetOptions): Check => {
    const { max } = options
    const tool = options.tool === undefined ? undefined : idOf(options.tool)
    return define<BudgetState>({
      family: 'call-budget',
      parts: tool === undefined ? [String(max)] : [tool, String(max)],
      ...(tool === undefined ? {} : { tool }),
      label: tool === undefined ? `callBudget(max=${max})` : `callBudget(${tool}, max=${max})`,
      description:
        tool === undefined
          ? `at most ${max} tool ${max === 1 ? 'call' : 'calls'} in a run`
          : `at most ${max} ${max === 1 ? 'call' : 'calls'} to ${tool} in a run`,
      options,
      initial: { calls: 0, violated: false },
      step: (state, event) => {
        if (!isCall(event, tool)) return state
        const calls = state.calls + 1
        return { calls, violated: calls > max }
      },
    })
  },
} as const
