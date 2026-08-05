import type { Formula } from '@rhysbalevicius/ltl-core'
import { parseFormula, subformulas } from '@rhysbalevicius/ltl-core'
import type { LoadedTrace, RuleManifestEntry, Summary, VerdictEvent, VerdictStatus } from './artifact.js'

export type Leaning = 'satisfy' | 'violate'

/** A run of consecutive events over which one rule held one status. */
export type Segment = {
  status: VerdictStatus
  /** Inclusive. */
  from: number
  /** Inclusive. */
  to: number
  leaning?: Leaning
  /** The verdict that opened this run, where one did; absent for the opening satisfied stretch. */
  opened?: VerdictEvent
  /** Events remaining at each seq in the run, when the rule has a single bounded operator. */
  countdown?: readonly number[]
}

export type Lane = {
  rule: RuleManifestEntry
  segments: readonly Segment[]
  /** The rule's terminal status, taken from the matrix. */
  terminal: VerdictStatus
  /** The verdict that carries the failure, where the rule failed. */
  cause?: VerdictEvent
  /** The single bounded window this rule counts down, where it has exactly one. */
  bound?: number
}

/**
 * The tightest bounded-future window a rule declares, but only when it declares exactly one.
 *
 * A verdict stream records that an obligation is open, not how long it has left, so a countdown has to come from the rule.
 * With one bounded operator the arithmetic is exact. With several, the deadline belongs to whichever is still open — which the
 * stream does not say — so no number is shown rather than a plausible wrong one.
 */
export function soleBound(entry: RuleManifestEntry): number | undefined {
  if (entry.formula === undefined) return undefined
  let formula: Formula
  try {
    formula = parseFormula(entry.formula)
  } catch {
    return undefined
  }
  const bounds = subformulas(formula)
    .filter((node) => node.kind === 'eventually')
    .map((node) => (node as { within: number }).within)
  return bounds.length === 1 ? bounds[0] : undefined
}

function countdownFor(bound: number | undefined, from: number, to: number): number[] | undefined {
  if (bound === undefined) return undefined
  const remaining: number[] = []
  for (let seq = from; seq <= to; seq += 1) remaining.push(Math.max(0, bound - (seq - from)))
  return remaining
}

/**
 * Folds a verdict stream into the runs one rule spends in each status.
 *
 * Verdicts are emitted on transition, so a rule's status at an event is whatever the most recent verdict for it said, starting
 * from satisfied. End-of-run resolution arrives at the last event's position, which is why the last verdict at a seq wins
 * rather than the first: the resolved status is the one the matrix reports and the one the lane must end on.
 */
export function laneFor(
  entry: RuleManifestEntry,
  verdicts: readonly VerdictEvent[],
  lastSeq: number,
  terminal: VerdictStatus,
): Lane {
  const bound = soleBound(entry)
  const mine = verdicts.filter((verdict) => verdict.rule.id === entry.id)

  const atSeq = new Map<number, VerdictEvent>()
  for (const verdict of mine) atSeq.set(verdict.seq, verdict)

  const segments: Segment[] = []
  let status: VerdictStatus = 'satisfied'
  let leaning: Leaning | undefined
  let opened: VerdictEvent | undefined
  let from = 0

  const close = (to: number) => {
    if (to < from) return
    const segment: Segment = { status, from, to }
    if (leaning !== undefined) segment.leaning = leaning
    if (opened !== undefined) segment.opened = opened
    const countdown = status === 'pending' ? countdownFor(bound, from, to) : undefined
    if (countdown !== undefined) segment.countdown = countdown
    segments.push(segment)
  }

  for (let seq = 0; seq <= lastSeq; seq += 1) {
    const verdict = atSeq.get(seq)
    if (verdict === undefined) continue
    if (verdict.status === status && verdict.leaning === leaning) continue
    close(seq - 1)
    status = verdict.status
    leaning = verdict.leaning
    opened = verdict
    from = seq
  }
  close(lastSeq)

  const lane: Lane = { rule: entry, segments, terminal }
  const cause = mine.find((verdict) => verdict.cause !== undefined)
  if (cause !== undefined) lane.cause = cause
  if (bound !== undefined) lane.bound = bound
  return lane
}

/** Every rule's lane for one trace, in manifest order, so the timeline and the matrix agree on row order. */
export function lanesFor(summary: Summary, trace: LoadedTrace): Lane[] {
  const lastSeq = Math.max(0, trace.entry.events - 1)
  const column = summary.matrix.traces.indexOf(trace.entry.id)

  return summary.rules.map((entry) => {
    const row = summary.matrix.rules.indexOf(entry.id)
    const terminal = summary.matrix.cells[row]?.[column] ?? 'satisfied'
    return laneFor(entry, trace.verdicts, lastSeq, terminal)
  })
}

/** The segment covering an event, which is what the scrubber reads out and what a lane hover explains. */
export function segmentAt(lane: Lane, seq: number): Segment | undefined {
  return lane.segments.find((segment) => seq >= segment.from && seq <= segment.to)
}

export function countdownAt(segment: Segment, seq: number): number | undefined {
  return segment.countdown?.[seq - segment.from]
}

export type StatusCount = { status: VerdictStatus; count: number }

/** How the rules came out for one trace, for the header readout. */
export function tallyOf(lanes: readonly Lane[]): StatusCount[] {
  const counts = new Map<VerdictStatus, number>()
  for (const lane of lanes) counts.set(lane.terminal, (counts.get(lane.terminal) ?? 0) + 1)
  return [...counts.entries()].map(([status, count]) => ({ status, count }))
}
