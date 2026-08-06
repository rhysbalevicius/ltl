import { createHash } from 'node:crypto'
import {
  checkTrace,
  createMonitor,
  describeFormula,
  FORMAT_VERSION,
  formulaToJSON,
} from '@rhysbalevicius/ltl-core'
import type {
  Action,
  FormulaJson,
  MonitorSpec,
  RunOutcome,
  TraceEvent,
  VerdictEvent,
  VerdictStatus,
} from '@rhysbalevicius/ltl-core'

export type LoadedTrace = {
  /** Stable identifier, normally the trace file's name. */
  id: string
  events: readonly TraceEvent[]
}

export type RuleManifestEntry = {
  id: string
  description: string
  mode: Action
  /** Standard notation, always present. */
  text: string
  /** The serializable form, present when every proposition in the rule is a matcher. */
  formula?: FormulaJson
}

export type TraceManifestEntry = {
  id: string
  runId: string
  events: number
  outcome: RunOutcome
  verdicts: string
}

export type Matrix = {
  rules: readonly string[]
  traces: readonly string[]
  /** Terminal status of each rule for each trace, indexed `[rule][trace]`. */
  cells: readonly (readonly VerdictStatus[])[]
}

export type StatusCounts = Record<VerdictStatus, number>

export type Summary = {
  formatVersion: number
  rules: readonly RuleManifestEntry[]
  traces: readonly TraceManifestEntry[]
  matrix: Matrix
  counts: StatusCounts
  /** Over the rule manifest and every trace, so derived verdicts that no longer match their inputs are detectable. */
  contentHash: string
}

export type Artifacts = {
  summary: Summary
  verdicts: ReadonlyMap<string, readonly VerdictEvent[]>
}

const TERMINAL_STATUS: Readonly<Record<string, RunOutcome>> = {
  success: 'completed',
  completed: 'completed',
  failed: 'errored',
  errored: 'errored',
  canceled: 'canceled',
  cancelled: 'canceled',
  bailed: 'canceled',
  tripwire: 'canceled',
}

/**
 * How a recorded run ended, read from its own closing event.
 *
 * A trace with no `run.finish` is an incomplete recording, so it counts as canceled rather than completed. That leaves an
 * obligation it never closed `unresolved` instead of `violated` — lenient by default, failing under strict — which is the
 * honest reading of a trace that simply stops.
 */
export function outcomeOf(events: readonly TraceEvent[]): RunOutcome {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as TraceEvent
    if (event.kind !== 'run.finish') continue
    const payload = event.payload
    const status =
      typeof payload === 'object' && payload !== null
        ? (payload as { status?: unknown }).status
        : undefined
    if (typeof status === 'string' && TERMINAL_STATUS[status] !== undefined) {
      return TERMINAL_STATUS[status] as RunOutcome
    }
    return 'completed'
  }
  return 'canceled'
}

export function runIdOf(events: readonly TraceEvent[]): string {
  return events[0]?.runId ?? ''
}

function manifestOf(spec: MonitorSpec, modes: ReadonlyMap<string, Action>): RuleManifestEntry[] {
  const rules = spec.rules.map((rule): RuleManifestEntry => {
    const entry: RuleManifestEntry = {
      id: rule.id,
      description: rule.description,
      mode: modes.get(rule.id) ?? 'observe',
      text: describeFormula(rule.formula),
    }
    try {
      entry.formula = formulaToJSON(rule.formula)
    } catch {
      // A rule written with the custom-predicate escape hatch is code, not data; the printed form still identifies it.
    }
    return entry
  })

  const checks = (spec.checks ?? []).map(
    (check): RuleManifestEntry => ({
      id: check.id,
      description: check.description,
      mode: modes.get(check.id) ?? 'observe',
      text: check.label,
    }),
  )

  return [...rules, ...checks]
}

function emptyCounts(): StatusCounts {
  return { satisfied: 0, violated: 0, pending: 0, unresolved: 0 }
}

function contentHash(manifest: readonly RuleManifestEntry[], traces: readonly LoadedTrace[]): string {
  const material = JSON.stringify({
    formatVersion: FORMAT_VERSION,
    rules: manifest.map((entry) => [entry.id, entry.description, entry.mode, entry.text, entry.formula ?? null]),
    traces: traces.map((trace) => [trace.id, trace.events]),
  })
  return `sha256:${createHash('sha256').update(material).digest('hex')}`
}

export type BuildOptions = {
  /** How each trace's verdict file is named, given the trace id. */
  verdictPath?: (traceId: string) => string
}

/**
 * Checks every trace against the rule set and assembles both artifacts.
 *
 * The matrix records each rule's terminal status per trace, which is what a red cell clicks through from. Counts are over
 * matrix cells rather than over the raw verdict stream, so they answer "how many rule-and-trace pairs went wrong" rather than
 * "how many transitions were emitted".
 */
export function buildArtifacts(
  spec: MonitorSpec,
  traces: readonly LoadedTrace[],
  options: BuildOptions = {},
): Artifacts {
  const verdictPath = options.verdictPath ?? ((id: string) => `${id}.verdicts.jsonl`)

  const duplicate = traces.map((trace) => trace.id).find((id, index, all) => all.indexOf(id) !== index)
  if (duplicate !== undefined) {
    throw new Error(`two traces share the id ${JSON.stringify(duplicate)}; ids key the verdict streams and must be unique`)
  }

  // Read from a monitor rather than recomputed, so the manifest reports the mode the engine will actually enforce.
  const modes: ReadonlyMap<string, Action> = createMonitor(spec).modes

  const manifest = manifestOf(spec, modes)
  const ruleIds = manifest.map((entry) => entry.id)
  const verdicts = new Map<string, readonly VerdictEvent[]>()
  const traceEntries: TraceManifestEntry[] = []
  const columns: VerdictStatus[][] = []
  const counts = emptyCounts()

  for (const trace of traces) {
    const outcome = outcomeOf(trace.events)
    const stream = checkTrace(spec, trace.events, outcome)
    verdicts.set(trace.id, stream)

    const terminal = new Map<string, VerdictStatus>()
    for (const verdict of stream) terminal.set(verdict.rule.id, verdict.status)

    // A zero-event trace resolved nothing: an empty recording is not evidence that every property held, so its cells read
    // `unresolved` — surfaced in the summary, failing only under `--strict`, like any other run that left no verdict.
    const column = ruleIds.map((id) => terminal.get(id) ?? (trace.events.length === 0 ? 'unresolved' : 'satisfied'))
    columns.push(column)
    for (const status of column) counts[status] += 1

    traceEntries.push({
      id: trace.id,
      runId: runIdOf(trace.events),
      events: trace.events.length,
      outcome,
      verdicts: verdictPath(trace.id),
    })
  }

  const cells = ruleIds.map((_, ruleIndex) => columns.map((column) => column[ruleIndex] as VerdictStatus))

  return {
    verdicts,
    summary: {
      formatVersion: FORMAT_VERSION,
      rules: manifest,
      traces: traceEntries,
      matrix: { rules: ruleIds, traces: traceEntries.map((entry) => entry.id), cells },
      counts,
      contentHash: contentHash(manifest, traces),
    },
  }
}

export function toJsonl(verdicts: readonly VerdictEvent[]): string {
  return verdicts.map((verdict) => JSON.stringify(verdict)).join('\n') + (verdicts.length === 0 ? '' : '\n')
}
