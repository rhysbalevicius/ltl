import type { RuleManifestEntry, VerdictEvent, VerdictStatus } from './artifact.js'
import type { Lane } from './lanes.js'
import { countdownAt, laneFor, segmentAt } from './lanes.js'
import type { Session } from './session.js'

export const SEVERITY: Readonly<Record<VerdictStatus, number>> = {
  satisfied: 0,
  unresolved: 1,
  pending: 2,
  violated: 3,
}

/**
 * Where a rule ended up, read from its own verdict stream rather than from the summary matrix.
 *
 * A live run has no matrix — nothing has written one yet — and a replay's matrix is derived from the same stream. Taking the
 * terminal from the stream in both cases is what lets one component render a recorded run and a running one without knowing
 * which it has.
 */
export function terminalOf(verdicts: readonly VerdictEvent[], ruleId: string): VerdictStatus {
  const mine = verdicts.filter((verdict) => verdict.rule.id === ruleId)
  return mine.at(-1)?.status ?? 'satisfied'
}

export function lanesForSession(rules: readonly RuleManifestEntry[], session: Session): Lane[] {
  const lastSeq = Math.max(0, session.events.length - 1)
  return rules.map((entry) => laneFor(entry, session.verdicts, lastSeq, terminalOf(session.verdicts, entry.id)))
}

export type Reading = {
  status: VerdictStatus
  leaning?: 'satisfy' | 'violate'
  /** Events left before a bounded obligation runs out, where the rule declares exactly one bound. */
  remaining?: number
}

/** What one rule says at one position — the chip's whole content. */
export function readingAt(lane: Lane, seq: number): Reading {
  const segment = segmentAt(lane, seq)
  if (segment === undefined) return { status: 'satisfied' }
  const remaining = countdownAt(segment, seq)
  return {
    status: segment.status,
    ...(segment.leaning === undefined ? {} : { leaning: segment.leaning }),
    ...(remaining === undefined ? {} : { remaining }),
  }
}

/** The worst any rule is doing at a position, which is the colour of one tick on the ribbon. */
export function worstAt(lanes: readonly Lane[], seq: number): VerdictStatus {
  let worst: VerdictStatus = 'satisfied'
  for (const lane of lanes) {
    const status = segmentAt(lane, seq)?.status
    if (status !== undefined && SEVERITY[status] > SEVERITY[worst]) worst = status
  }
  return worst
}

export const STATUS_COLOUR: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'var(--color-satisfied)',
  pending: 'var(--color-pending)',
  violated: 'var(--color-violated)',
  unresolved: 'var(--color-unresolved)',
}

export const STATUS_TEXT: Readonly<Record<VerdictStatus, string>> = {
  satisfied: 'text-satisfied',
  pending: 'text-pending',
  violated: 'text-violated',
  unresolved: 'text-unresolved',
}
