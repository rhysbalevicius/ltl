import type { CtlBinaryOp, CtlUnaryOp, Formula, Quantified } from './formula.js'
import type { FormulaInput } from './ltl.js'
import { operands } from './ltl.js'

function unary(op: CtlUnaryOp, input: FormulaInput): Quantified {
  const [sub] = operands('quantified', [input], ['sub'])
  return { kind: 'quantified', op, sub: sub as Formula }
}

function binary(op: CtlBinaryOp, left: FormulaInput, right: FormulaInput): Quantified {
  const [l, r] = operands('quantified', [left, right], ['left', 'right'])
  return { kind: 'quantified', op, left: l as Formula, right: r as Formula }
}

/**
 * The CTL path quantifiers — the branching-time layer, evaluated only by static analysis over a workflow graph.
 *
 * A monitor observes one future, so `createMonitor` rejects any rule containing these; `ltl analyze verify` is where they
 * mean something. Operands are state formulas: propositions, boolean connectives, and further quantified subformulas.
 * Linear temporal operators may not sit under a quantifier, and payload matchers are rejected at analyze time because
 * payloads do not exist statically.
 */
export const CTL = {
  /** On every path, at every state: `f` holds everywhere reachable. Universal — sound over the extracted graph. */
  AG: (input: FormulaInput): Quantified => unary('AG', input),
  /** On some path, at some state: `f` is reachable. Existential — possibilistic over the extracted graph. */
  EF: (input: FormulaInput): Quantified => unary('EF', input),
  /** On every path, eventually `f`. */
  AF: (input: FormulaInput): Quantified => unary('AF', input),
  /** On some path, `f` holds forever. */
  EG: (input: FormulaInput): Quantified => unary('EG', input),
  /** In every immediate successor, `f`. */
  AX: (input: FormulaInput): Quantified => unary('AX', input),
  /** In some immediate successor, `f`. */
  EX: (input: FormulaInput): Quantified => unary('EX', input),
  /** On every path, `left` holds until `right` does, and `right` eventually does. */
  AU: (left: FormulaInput, right: FormulaInput): Quantified => binary('AU', left, right),
  /** On some path, `left` holds until `right` does. */
  EU: (left: FormulaInput, right: FormulaInput): Quantified => binary('EU', left, right),
} as const
