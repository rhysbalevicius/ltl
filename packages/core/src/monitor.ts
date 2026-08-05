import type { AutomatonState, Program, RunOutcome } from './automaton'
import { compileFormula, initialState, resolveAutomaton, stepAutomaton } from './automaton'
import type { ValidationIssue, ValidationWarning } from './errors'
import { ValidationError } from './errors'
import type { TraceEvent } from './event'
import type { Rule } from './rule'
import type { Action, Leaning, VerdictEvent, VerdictStatus } from './verdict'
import { validateFormula } from './wellformed'

export type MonitorSpec = {
  rules: readonly Rule[]
  /** Global default when a rule carries no `mode`. */
  onViolation?: Action
  /** Shorthand for a global `'abort'` policy — the demo flag (DESIGN §9). */
  enforce?: boolean
}

export type PropertyState = Readonly<{
  ruleId: string
  automaton: AutomatonState
  status: VerdictStatus
  leaning?: Leaning
}>

export type MonitorState = ReadonlyArray<PropertyState>

export type Transition = {
  state: MonitorState
  verdicts: VerdictEvent[]
}

export interface Monitor {
  /** Evaluates a candidate event and discards the resulting state — the enforcement hook (DESIGN §8). */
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
  readonly modes: ReadonlyMap<string, Action>
  readonly warnings: readonly ValidationWarning[]
}

type CompiledRule = {
  rule: Rule
  program: Program
  mode: Action
}

function modeFor(rule: Rule, spec: MonitorSpec): Action {
  if (rule.mode !== undefined) return rule.mode
  if (spec.enforce === true) return 'abort'
  return spec.onViolation ?? 'observe'
}

function compileRules(spec: MonitorSpec): { compiled: CompiledRule[]; warnings: ValidationWarning[] } {
  const issues: ValidationIssue[] = []
  const warnings: ValidationWarning[] = []
  const seen = new Set<string>()
  const compiled: CompiledRule[] = []

  spec.rules.forEach((rule, index) => {
    const path = `rules[${index}]`

    if (typeof rule.id !== 'string' || rule.id === '') {
      issues.push({ path: `${path}.id`, message: 'every rule needs a stable, non-empty id' })
    } else if (seen.has(rule.id)) {
      issues.push({ path: `${path}.id`, message: `duplicate rule id '${rule.id}'` })
    } else {
      seen.add(rule.id)
    }

    if (typeof rule.description !== 'string' || rule.description === '') {
      issues.push({ path: `${path}.description`, message: 'every rule needs a human description' })
    }

    const report = validateFormula(rule.formula, `${path}.formula`)
    issues.push(...report.issues)
    warnings.push(...report.warnings)

    if (report.issues.length === 0) {
      compiled.push({ rule, program: compileFormula(rule.formula), mode: modeFor(rule, spec) })
    }
  })

  if (issues.length > 0) throw new ValidationError('monitor spec', issues)
  return { compiled, warnings }
}

function verdictOf(
  compiled: CompiledRule,
  event: Pick<TraceEvent, 'runId' | 'seq'>,
  status: VerdictStatus,
  leaning: Leaning | undefined,
  cause: VerdictEvent['cause'],
): VerdictEvent {
  const verdict: VerdictEvent = {
    runId: event.runId,
    seq: event.seq,
    rule: { id: compiled.rule.id, description: compiled.rule.description },
    status,
    mode: compiled.mode,
  }
  if (leaning !== undefined) verdict.leaning = leaning
  if (cause !== undefined) verdict.cause = cause
  return verdict
}

/**
 * Builds a monitor over a rule set (DESIGN §8).
 *
 * The transition is pure and the state immutable, which is what lets enforcement, replay, timeline scrubbing, and CI batch
 * checking be the same function called in different loops. `peek` is that function with the new state discarded.
 */
export function createMonitor(spec: MonitorSpec): Monitor {
  const { compiled, warnings } = compileRules(spec)

  const initial: MonitorState = compiled.map((entry) => ({
    ruleId: entry.rule.id,
    automaton: initialState(entry.program),
    status: 'satisfied' as VerdictStatus,
  }))

  let committed: MonitorState = initial
  let lastEvent: TraceEvent | undefined
  let finished = false

  const next = (state: MonitorState, event: TraceEvent): Transition => {
    const verdicts: VerdictEvent[] = []
    const nextState = state.map((property, index) => {
      const entry = compiled[index] as CompiledRule
      const outcome = stepAutomaton(entry.program, property.automaton, event)
      const { status, leaning, cause } = outcome.verdict

      if (status !== property.status || leaning !== property.leaning) {
        verdicts.push(verdictOf(entry, event, status, leaning, cause))
      }

      const updated: PropertyState = { ruleId: property.ruleId, automaton: outcome.state, status }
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
      committed = committed.map((property, index) => {
        const entry = compiled[index] as CompiledRule
        const resolved = resolveAutomaton(entry.program, property.automaton, outcome)
        verdicts.push(
          verdictOf(entry, lastEvent as TraceEvent, resolved.status, undefined, resolved.cause),
        )
        return { ruleId: property.ruleId, automaton: property.automaton, status: resolved.status }
      })

      return verdicts
    },

    get state() {
      return committed
    },

    initialState: initial,
    rules: compiled.map((entry) => entry.rule),
    modes: new Map(compiled.map((entry) => [entry.rule.id, entry.mode])),
    warnings,
  }
}

/** Batch checking is the same transition folded over a recorded trace — no second engine (DESIGN §8). */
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
