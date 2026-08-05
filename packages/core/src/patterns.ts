import type { Formula } from './formula.js'
import type { FormulaInput } from './ltl.js'
import { LTL } from './ltl.js'

/** Opinionated window for response-shaped properties, applied by Layer 2 and Layer 3 unless the author overrides it. */
export const DEFAULT_WITHIN = 20

/**
 * Where a pattern applies.
 *
 * `{ after }` opens at the enabling event and never closes; adding `until` closes the window at the next matching event, so the
 * pattern applies again each time the window reopens. `{ before }` covers the prefix up to the first matching event.
 */
export type PatternScope =
  | 'globally'
  | { readonly after: FormulaInput; readonly until?: FormulaInput }
  | { readonly before: FormulaInput }

export type AbsenceOptions = { scope?: PatternScope }
export type ResponseOptions = { within?: number }

/** The past-definite formula that is true exactly while the scope is open, or undefined when the scope is the whole run. */
function activeIn(scope: PatternScope): Formula | undefined {
  if (scope === 'globally') return undefined
  if ('before' in scope) return LTL.not(LTL.once(scope.before))
  if (scope.until !== undefined) return LTL.since(LTL.not(scope.until), scope.after)
  return LTL.once(scope.after)
}

function scoped(scope: PatternScope, body: FormulaInput): Formula {
  const active = activeIn(scope)
  return LTL.always(active === undefined ? LTL.atom(body) : LTL.implies(active, body))
}

/**
 * Layer 2: the specification patterns of the requirements literature, for authors who already know the shape they want.
 *
 * Each returns a Layer 1 formula; pairing it with an id and description is the caller's job, or Layer 3's.
 */
export const Patterns = {
  /**
   * `p` never holds while the scope is open.
   *
   * Layer 1, globally: `G(!p)`
   * Layer 1, after `q`: `G(O q -> !p)`
   */
  absence: (p: FormulaInput, options: AbsenceOptions = {}): Formula =>
    scoped(options.scope ?? 'globally', LTL.not(p)),

  /**
   * `q` may only occur once `p` has occurred; the enabling event itself counts.
   *
   * Layer 1: `G(q -> O p)`
   */
  precedence: (p: FormulaInput, q: FormulaInput): Formula => LTL.always(LTL.implies(q, LTL.once(p))),

  /**
   * Every `p` is followed by a `q` within `within` events, counting the triggering event itself.
   *
   * Layer 1: `G(p -> F<=k q)`
   */
  response: (p: FormulaInput, q: FormulaInput, options: ResponseOptions = {}): Formula =>
    LTL.always(LTL.implies(p, LTL.eventually(q, { within: options.within ?? DEFAULT_WITHIN }))),
} as const
