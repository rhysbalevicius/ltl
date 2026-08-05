import type { Action, TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'

export type Violation = VerdictEvent & { status: 'violated' }

export type PolicyCtx = {
  /** The candidate event the decision is about — it has not been committed yet. */
  event: TraceEvent
  /** Every verdict the candidate produced, not only the violations. */
  verdicts: readonly VerdictEvent[]
  /** Where the interception happened, which decides whether `suspend` is reachable. */
  site: 'tool' | 'step'
  abortSignal?: AbortSignal
}

export type Policy = Action | ((violations: readonly Violation[], ctx: PolicyCtx) => Action | Promise<Action>)

const SEVERITY: Readonly<Record<Action, number>> = { observe: 0, deny: 1, suspend: 2, abort: 3 }

export function violationsOf(verdicts: readonly VerdictEvent[]): Violation[] {
  return verdicts.filter((verdict): verdict is Violation => verdict.status === 'violated')
}

/**
 * The action a set of simultaneous violations calls for.
 *
 * Rules carry their own mode, so several may be violated by one event with different intentions. The strictest wins: a run that
 * should have aborted must not merely log because a second, gentler rule also fired.
 */
export function policyFor(violations: readonly Violation[]): Action {
  return violations.reduce<Action>(
    (strictest, violation) => (SEVERITY[violation.mode] > SEVERITY[strictest] ? violation.mode : strictest),
    'observe',
  )
}

export async function decide(policy: Policy | undefined, violations: readonly Violation[], ctx: PolicyCtx): Promise<Action> {
  if (violations.length === 0) return 'observe'
  if (policy === undefined) return policyFor(violations)
  if (typeof policy === 'string') return policy
  return policy(violations, ctx)
}

export type ViolationSummary = {
  ruleId: string
  description: string
  seq: number
  subformula?: string
}

/** The object a denied tool call returns in place of its output, written to be read by a model rather than a debugger. */
export type ViolationResult = {
  blocked: true
  message: string
  violations: readonly ViolationSummary[]
}

export function summarize(violations: readonly Violation[]): ViolationSummary[] {
  return violations.map((violation) => {
    const summary: ViolationSummary = {
      ruleId: violation.rule.id,
      description: violation.rule.description,
      seq: violation.seq,
    }
    if (violation.cause !== undefined) summary.subformula = violation.cause.subformula
    return summary
  })
}

export function violationMessage(violations: readonly Violation[]): string {
  const blocked = violations
    .map((violation) => `${violation.rule.id}: ${violation.rule.description}`)
    .join('; ')
  return `blocked by ${blocked}`
}

export function violationResult(violations: readonly Violation[]): ViolationResult {
  return { blocked: true, message: violationMessage(violations), violations: summarize(violations) }
}

/** Thrown at the interception point when the decision is `abort`, so the failure surfaces where the side effect would have been. */
export class ViolationError extends Error {
  readonly violations: readonly ViolationSummary[]
  readonly event: TraceEvent

  constructor(violations: readonly Violation[], event: TraceEvent) {
    super(violationMessage(violations))
    this.name = 'ViolationError'
    this.violations = summarize(violations)
    this.event = event
  }
}
