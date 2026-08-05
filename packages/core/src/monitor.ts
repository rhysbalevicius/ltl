import type { AutomatonVerdict, RunOutcome } from './automaton.js'
import { compileFormula, initialState, resolveAutomaton, stepAutomaton } from './automaton.js'
import type { Check } from './check.js'
import type { ValidationIssue, ValidationWarning } from './errors.js'
import { ValidationError } from './errors.js'
import type { TraceEvent } from './event.js'
import type { Rule } from './rule.js'
import type { Action, Leaning, VerdictEvent, VerdictStatus } from './verdict.js'
import { validateRules } from './wellformed.js'

export type MonitorSpec = {
  rules: readonly Rule[]
  /** Built-in counting and repetition properties, evaluated alongside the rules and reported identically. */
  checks?: readonly Check[]
  /** Global default when a rule or check carries no `mode`. */
  onViolation?: Action
  /** Shorthand for a global `'abort'` policy — the demo flag. */
  enforce?: boolean
}

export type PropertyState = Readonly<{
  ruleId: string
  /** Opaque per-property state: a formula's recurrence and obligations, or a check's counters. */
  automaton: unknown
  status: VerdictStatus
  leaning?: Leaning
}>

export type MonitorState = ReadonlyArray<PropertyState>

export type Transition = {
  state: MonitorState
  verdicts: VerdictEvent[]
}

export interface Monitor {
  /** Evaluates a candidate event and discards the resulting state — the enforcement hook. */
  peek(event: TraceEvent): VerdictEvent[]
  /** Commits an event. */
  step(event: TraceEvent): VerdictEvent[]
  /** End-of-trace resolution; idempotent, and a no-op when no event was ever committed. */
  finish(outcome?: RunOutcome): VerdictEvent[]
  /** The pure transition every mode reuses: `(state, event) -> { state, verdicts }`. */
  next(state: MonitorState, event: TraceEvent): Transition
  readonly state: MonitorState
  readonly initialState: MonitorState
  readonly rules: readonly Rule[]
  readonly checks: readonly Check[]
  readonly modes: ReadonlyMap<string, Action>
  readonly warnings: readonly ValidationWarning[]
}

/** What the monitor folds over: a compiled rule and a native check reduce to the same three operations. */
type Property = {
  id: string
  description: string
  mode: Action
  initial: unknown
  step(state: unknown, event: TraceEvent): { state: unknown; verdict: AutomatonVerdict }
  resolve(state: unknown, outcome: RunOutcome): AutomatonVerdict
}

function modeFor(carrier: { mode?: Action }, spec: MonitorSpec): Action {
  if (carrier.mode !== undefined) return carrier.mode
  if (spec.enforce === true) return 'abort'
  return spec.onViolation ?? 'observe'
}

function fromRule(rule: Rule, spec: MonitorSpec): Property {
  const program = compileFormula(rule.formula)
  return {
    id: rule.id,
    description: rule.description,
    mode: modeFor(rule, spec),
    initial: initialState(program),
    step: (state, event) => {
      const outcome = stepAutomaton(program, state as ReturnType<typeof initialState>, event)
      return { state: outcome.state, verdict: outcome.verdict }
    },
    resolve: (state, outcome) =>
      resolveAutomaton(program, state as ReturnType<typeof initialState>, outcome),
  }
}

function fromCheck(check: Check, spec: MonitorSpec): Property {
  return {
    id: check.id,
    description: check.description,
    mode: modeFor(check, spec),
    initial: check.initial,
    step: (state, event) => check.step(state, event),
    resolve: (state, outcome) => check.resolve(state, outcome),
  }
}

function compileSpec(spec: MonitorSpec): { properties: Property[]; warnings: readonly ValidationWarning[] } {
  const { issues, warnings } = validateRules(spec.rules)
  const checks = spec.checks ?? []
  const taken = new Set(spec.rules.map((rule) => rule.id))
  const checkIssues: ValidationIssue[] = []

  checks.forEach((check, index) => {
    const path = `checks[${index}].id`
    if (typeof check.id !== 'string' || check.id === '') {
      checkIssues.push({ path, message: 'every check needs a stable, non-empty id' })
    } else if (taken.has(check.id)) {
      checkIssues.push({ path, message: `duplicate rule id '${check.id}'` })
    } else {
      taken.add(check.id)
    }
  })

  const all = [...issues, ...checkIssues]
  if (all.length > 0) throw new ValidationError('monitor spec', all)

  return {
    properties: [
      ...spec.rules.map((rule) => fromRule(rule, spec)),
      ...checks.map((check) => fromCheck(check, spec)),
    ],
    warnings,
  }
}

function verdictOf(
  property: Property,
  event: Pick<TraceEvent, 'runId' | 'seq'>,
  status: VerdictStatus,
  leaning: Leaning | undefined,
  cause: VerdictEvent['cause'],
): VerdictEvent {
  const verdict: VerdictEvent = {
    runId: event.runId,
    seq: event.seq,
    rule: { id: property.id, description: property.description },
    status,
    mode: property.mode,
  }
  if (leaning !== undefined) verdict.leaning = leaning
  if (cause !== undefined) verdict.cause = cause
  return verdict
}

/**
 * Builds a monitor over a rule set and its native checks.
 *
 * The transition is pure and the state immutable, which is what lets enforcement, replay, timeline scrubbing, and CI batch
 * checking be the same function called in different loops. `peek` is that function with the new state discarded.
 */
export function createMonitor(spec: MonitorSpec): Monitor {
  const { properties, warnings } = compileSpec(spec)

  const initial: MonitorState = properties.map((property) => ({
    ruleId: property.id,
    automaton: property.initial,
    status: 'satisfied' as VerdictStatus,
  }))

  let committed: MonitorState = initial
  let lastEvent: TraceEvent | undefined
  let finished = false

  const next = (state: MonitorState, event: TraceEvent): Transition => {
    const verdicts: VerdictEvent[] = []
    const nextState = state.map((entry, index) => {
      const property = properties[index] as Property
      const outcome = property.step(entry.automaton, event)
      const { status, leaning, cause } = outcome.verdict

      if (status !== entry.status || leaning !== entry.leaning) {
        verdicts.push(verdictOf(property, event, status, leaning, cause))
      }

      const updated: PropertyState = { ruleId: entry.ruleId, automaton: outcome.state, status }
      return leaning === undefined ? updated : { ...updated, leaning }
    })

    return { state: nextState, verdicts }
  }

  return {
    next,

    peek: (event) => next(committed, event).verdicts,

    step: (event) => {
      const transition = next(committed, event)
      committed = transition.state
      lastEvent = event
      return transition.verdicts
    },

    finish: (outcome: RunOutcome = 'completed') => {
      if (finished || lastEvent === undefined) return []
      finished = true

      const verdicts: VerdictEvent[] = []
      committed = committed.map((entry, index) => {
        const property = properties[index] as Property
        const resolved = property.resolve(entry.automaton, outcome)
        verdicts.push(
          verdictOf(property, lastEvent as TraceEvent, resolved.status, undefined, resolved.cause),
        )
        return { ruleId: entry.ruleId, automaton: entry.automaton, status: resolved.status }
      })

      return verdicts
    },

    get state() {
      return committed
    },

    initialState: initial,
    rules: spec.rules,
    checks: spec.checks ?? [],
    modes: new Map(properties.map((property) => [property.id, property.mode])),
    warnings,
  }
}

/** Batch checking is the same transition folded over a recorded trace — no second engine. */
export function checkTrace(
  spec: MonitorSpec,
  events: readonly TraceEvent[],
  outcome: RunOutcome = 'completed',
): VerdictEvent[] {
  const monitor = createMonitor(spec)
  const verdicts: VerdictEvent[] = []
  for (const event of events) verdicts.push(...monitor.step(event))
  verdicts.push(...monitor.finish(outcome))
  return verdicts
}
