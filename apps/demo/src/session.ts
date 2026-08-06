import type { RunOutcome, TraceEvent, VerdictEvent } from './artifact.js'
import type { RefusedCall } from './scenario.js'

export type SessionStatus = 'idle' | 'running' | 'suspended' | 'done' | 'failed'

/** A pause the demo is expected to answer, which is what a `suspend` rule produces at the moment it fires. */
export type Pause = {
  message: string
  ruleIds: readonly string[]
}

/**
 * One run, whether it was recorded a month ago or is arriving over a socket right now.
 *
 * Replay and live differ only in how this fills up: a replay has it complete before the first frame is drawn, and a live run
 * grows it an event at a time. Everything downstream — the graph, the rules, the ribbon — reads this and nothing else, which
 * is what keeps the two modes from drifting into two different demos.
 */
export type Session = {
  mode: 'replay' | 'live'
  runId: string
  definitionId: string
  description: string
  events: readonly TraceEvent[]
  verdicts: readonly VerdictEvent[]
  refusals: readonly RefusedCall[]
  status: SessionStatus
  outcome?: RunOutcome
  pause?: Pause
  problem?: string
}

export const lastSeq = (session: Session): number => Math.max(0, session.events.length - 1)

/** The verdicts a single event produced, which is what the inspector shows beside it. */
export function verdictsAt(session: Session, seq: number): VerdictEvent[] {
  return session.verdicts.filter((verdict) => verdict.seq === seq)
}

export function refusalsAt(session: Session, seq: number): RefusedCall[] {
  return session.refusals.filter((refusal) => refusal.seq === seq)
}
