import type { TraceEvent } from './event'

/**
 * The public verdict lattice (DESIGN §9, D3). This is the single definition site — nothing else may restate these values.
 *
 * `pending` exists only mid-run; `unresolved` exists only after `finish()`.
 */
export type VerdictStatus = 'satisfied' | 'violated' | 'pending' | 'unresolved'

/** RV-LTL presumption values, carried only on `pending` and rendered as amber-with-tilt in the viewer. */
export type Leaning = 'satisfy' | 'violate'

/** Enforcement actions in escalating order (DESIGN §9). */
export type Action = 'observe' | 'deny' | 'suspend' | 'abort'

export type VerdictCause = {
  event: TraceEvent
  subformula: string
}

export type VerdictRuleRef = {
  id: string
  description: string
}

export type VerdictEvent = {
  runId: string
  seq: number
  rule: VerdictRuleRef
  status: VerdictStatus
  leaning?: Leaning
  cause?: VerdictCause
  mode: Action
}
