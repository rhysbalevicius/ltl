import { ValidationError } from './errors.js'
import type {
  Always,
  And,
  Atom,
  Eventually,
  Formula,
  FormulaKind,
  Historically,
  Implies,
  Next,
  Not,
  Once,
  Or,
  Prev,
  Since,
} from './formula.js'
import type { Matcher } from './matcher.js'
import { compileMatcher, isProp } from './matcher.js'
import type { Prop } from './proposition.js'
import {
  containsAlways,
  containsQuantifier,
  firstFutureKind,
  FORMULA_KINDS,
  FUTURE_KINDS,
  NESTED_ALWAYS_MESSAGE,
  PAST_KINDS,
  UNBOUNDED_LIVENESS_MESSAGE,
  futureOperatorMessage,
  quantifierUnderTemporalMessage,
} from './wellformed.js'

/** Anything a combinator accepts in operand position: a formula, a serializable matcher, or a compiled proposition. */
export type FormulaInput = Formula | Matcher | Prop

export type EventuallyOptions = { within: number }

function reject(path: string, message: string): never {
  throw new ValidationError('formula', [{ path, message }])
}

const FORMULA_SHAPE: readonly string[] = [
  'prop',
  'matcher',
  'operand',
  'operands',
  'antecedent',
  'consequent',
  'left',
  'right',
  'sub',
]

/**
 * Tells an operator node from a matcher.
 *
 * A matcher's `kind` is an open string so a rule set written against a newer adapter still loads, which means an event kind
 * could one day be spelled like an operator. Shape settles it: an operator node carries an operand and a matcher never does,
 * and a matcher is the only one of the two with a `name` or a `payload`. A node that is neither is read as an operator, so a
 * misspelt formula still fails with the operator error it deserves rather than silently matching nothing.
 */
function isFormula(value: FormulaInput): value is Formula {
  if (!(FORMULA_KINDS as readonly string[]).includes((value as Formula).kind)) return false
  const record = value as unknown as Record<string, unknown>
  if (FORMULA_SHAPE.some((key) => key in record)) return true
  return !('name' in record || 'payload' in record)
}

/** Lifts a matcher or proposition into an atom, leaving formulas untouched. */
export function atom(input: FormulaInput): Formula {
  if (isProp(input as Matcher | Prop)) return { kind: 'atom', prop: input as Prop }
  if (isFormula(input)) return input
  const matcher = input as Matcher
  return { kind: 'atom', prop: compileMatcher(matcher), matcher }
}

export function operands(outer: FormulaKind, inputs: readonly FormulaInput[], labels: readonly string[]): Formula[] {
  return inputs.map((input, index) => {
    const path = labels[index] ?? `operands[${index}]`
    const formula = atom(input)

    if (outer !== 'always' && containsAlways(formula)) reject(path, NESTED_ALWAYS_MESSAGE)

    if (PAST_KINDS.has(outer) || FUTURE_KINDS.has(outer)) {
      const inner = firstFutureKind(formula)
      if (inner !== undefined) reject(path, futureOperatorMessage(outer, inner))
      // A quantified subformula is a state formula over the workflow graph; folding one into a linear operator's
      // recurrence would need a value no single trace can supply, so the confinement mirrors the future-operator rule.
      if (containsQuantifier(formula)) reject(path, quantifierUnderTemporalMessage(outer))
    }

    return formula
  })
}

function one(outer: FormulaKind, input: FormulaInput, label = 'operand'): Formula {
  return operands(outer, [input], [label])[0] as Formula
}

/**
 * Layer 1: the raw combinators that every other authoring layer compiles to.
 *
 * Each constructor validates locally so a malformed property fails at its own call site rather than at `createMonitor`. Three
 * rules are enforced here: `eventually` needs an explicit `within`, `always` is root-only, and future operators may sit only
 * under boolean connectives.
 */
export const LTL = {
  atom: (input: FormulaInput): Formula => atom(input),

  not: (input: FormulaInput): Not => ({ kind: 'not', operand: one('not', input) }),

  and: (...inputs: readonly FormulaInput[]): And => {
    if (inputs.length === 0) reject('operands', '`and` requires at least one operand')
    return { kind: 'and', operands: operands('and', inputs, []) }
  },

  or: (...inputs: readonly FormulaInput[]): Or => {
    if (inputs.length === 0) reject('operands', '`or` requires at least one operand')
    return { kind: 'or', operands: operands('or', inputs, []) }
  },

  implies: (antecedent: FormulaInput, consequent: FormulaInput): Implies => {
    const [a, b] = operands('implies', [antecedent, consequent], ['antecedent', 'consequent'])
    return { kind: 'implies', antecedent: a as Formula, consequent: b as Formula }
  },

  /** Safety over the whole run. Root-only: a nested `always` could never settle before the run ends. */
  always: (input: FormulaInput): Always => ({ kind: 'always', operand: one('always', input) }),

  /** True when the operand held at the immediately preceding event; false at the first event of a run. */
  prev: (input: FormulaInput): Prev => ({ kind: 'prev', operand: one('prev', input) }),

  /** True when the operand has held at least once, at or before the current event. */
  once: (input: FormulaInput): Once => ({ kind: 'once', operand: one('once', input) }),

  /** True when the operand has held at every event so far. */
  historically: (input: FormulaInput): Historically => ({
    kind: 'historically',
    operand: one('historically', input),
  }),

  /** `left S right`: `right` held at some past event and `left` has held at every event since. */
  since: (left: FormulaInput, right: FormulaInput): Since => {
    const [l, r] = operands('since', [left, right], ['left', 'right'])
    return { kind: 'since', left: l as Formula, right: r as Formula }
  },

  /** True when the operand holds at the next event; leaves an obligation open for exactly one event. */
  next: (input: FormulaInput): Next => ({ kind: 'next', operand: one('next', input) }),

  /** True when the operand holds at some event from here through `within` events later, inclusive of the current event. */
  eventually: (input: FormulaInput, options: EventuallyOptions): Eventually => {
    if (options === undefined || options === null || !Object.hasOwn(options, 'within')) {
      reject('within', UNBOUNDED_LIVENESS_MESSAGE)
    }
    const { within } = options
    if (typeof within !== 'number' || !Number.isInteger(within) || within < 1) {
      reject('within', '`within` must be a positive integer number of events')
    }
    return { kind: 'eventually', operand: one('eventually', input), within }
  },
} as const

export type { Always, And, Atom, Eventually, Historically, Implies, Next, Not, Once, Or, Prev, Since }
