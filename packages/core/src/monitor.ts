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
  /**
   * Told when a custom predicate throws. The event still evaluates — the throwing proposition reads as "does not match", the
   * same answer a matcher gives to a payload it cannot read — so a broken rule degrades a property instead of crashing a run.
   * The hook is telemetry: it may fire during `peek` as well as `step`, and its own errors are swallowed.
   */
  onPredicateError?: (error: unknown, context: { ruleId: string; event: TraceEvent }) => void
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
  /** Evaluates a candidate event against its run's committed state and discards the result — the enforcement hook. */
  peek(event: TraceEvent): VerdictEvent[]
  /** Commits an event to the state of the run named by its `runId`. Runs never see each other's history. */
  step(event: TraceEvent): VerdictEvent[]
  /**
   * End-of-trace resolution; idempotent per run, and a no-op for a run that never committed an event.
   *
   * Naming a `runId` resolves that run alone; omitting it resolves every run this monitor has seen, which is the whole
   * monitor when only one run ever stepped.
   */
  finish(outcome?: RunOutcome, runId?: string): VerdictEvent[]
  /** The pure transition every mode reuses: `(state, event) -> { state, verdicts }`. */
  next(state: MonitorState, event: TraceEvent): Transition
  /** The committed state of one run; the initial state for a run this monitor has not seen. */
  stateFor(runId: string): MonitorState
  /** Drops a run's state. A long-lived guard that outlives its runs calls this after `finish` to keep memory bounded. */
  release(runId: string): void
  /** The committed state of the most recently stepped run — the whole story when one run is all there is. */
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
  step(
    state: unknown,
    event: TraceEvent,
    onError?: (error: unknown) => void,
  ): { state: unknown; verdict: AutomatonVerdict }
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
    step: (state, event, onError) => {
      const outcome = stepAutomaton(program, state as ReturnType<typeof initialState>, event, onError)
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

type RunEntry = {
  state: MonitorState
  lastEvent: TraceEvent
  finished: boolean
}

/**
 * Builds a monitor over a rule set and its native checks.
 *
 * The transition is pure and the state immutable, which is what lets enforcement, replay, timeline scrubbing, and CI batch
 * checking be the same function called in different loops. `peek` is that function with the new state discarded.
 *
 * Committed state is partitioned by `runId`: every event advances the state of its own run and no other, so one monitor can
 * stand in front of interleaved runs without an approval in one run satisfying a prerequisite in another. Verdicts already
 * carry the run they belong to; partitioning makes the state agree with them. The cost is per-run state that lives until
 * `release`, and one obligation on adapters: events that belong together must carry the same `runId`, which is what sharing
 * one trace source between a guard and an observer is for.
 */
export function createMonitor(spec: MonitorSpec): Monitor {
  const { properties, warnings } = compileSpec(spec)

  const initial: MonitorState = properties.map((property) => ({
    ruleId: property.id,
    automaton: property.initial,
    status: 'satisfied' as VerdictStatus,
  }))

  const runs = new Map<string, RunEntry>()
  let lastRunId: string | undefined

  const errorSink = (property: Property, event: TraceEvent) => {
    const hook = spec.onPredicateError
    if (hook === undefined) return undefined
    return (error: unknown) => {
      try {
        hook(error, { ruleId: property.id, event })
      } catch {
        // Telemetry must never take down the transition it reports on.
      }
    }
  }

  const next = (state: MonitorState, event: TraceEvent): Transition => {
    const verdicts: VerdictEvent[] = []
    const nextState = state.map((entry, index) => {
      const property = properties[index] as Property
      const outcome = property.step(entry.automaton, event, errorSink(property, event))
      const { status, leaning, cause } = outcome.verdict

      if (status !== entry.status || leaning !== entry.leaning) {
        verdicts.push(verdictOf(property, event, status, leaning, cause))
      }

      const updated: PropertyState = { ruleId: entry.ruleId, automaton: outcome.state, status }
      return leaning === undefined ? updated : { ...updated, leaning }
    })

    return { state: nextState, verdicts }
  }

  const stateFor = (runId: string): MonitorState => runs.get(runId)?.state ?? initial

  const finishRun = (entry: RunEntry, outcome: RunOutcome): VerdictEvent[] => {
    if (entry.finished) return []
    entry.finished = true

    const verdicts: VerdictEvent[] = []
    entry.state = entry.state.map((propertyState, index) => {
      const property = properties[index] as Property
      const resolved = property.resolve(propertyState.automaton, outcome)
      verdicts.push(
        verdictOf(property, entry.lastEvent, resolved.status, undefined, resolved.cause),
      )
      return { ruleId: propertyState.ruleId, automaton: propertyState.automaton, status: resolved.status }
    })

    return verdicts
  }

  return {
    next,

    stateFor,

    peek: (event) => next(stateFor(event.runId), event).verdicts,

    step: (event) => {
      const transition = next(stateFor(event.runId), event)
      const entry = runs.get(event.runId)
      if (entry === undefined) {
        runs.set(event.runId, { state: transition.state, lastEvent: event, finished: false })
      } else {
        entry.state = transition.state
        entry.lastEvent = event
      }
      lastRunId = event.runId
      return transition.verdicts
    },

    finish: (outcome: RunOutcome = 'completed', runId?: string) => {
      if (runId !== undefined) {
        const entry = runs.get(runId)
        return entry === undefined ? [] : finishRun(entry, outcome)
      }
      const verdicts: VerdictEvent[] = []
      for (const entry of runs.values()) verdicts.push(...finishRun(entry, outcome))
      return verdicts
    },

    release: (runId) => {
      runs.delete(runId)
      if (lastRunId === runId) lastRunId = undefined
    },

    get state() {
      return lastRunId === undefined ? initial : stateFor(lastRunId)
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
