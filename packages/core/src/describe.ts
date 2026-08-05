import type { Formula } from './formula'

const PRECEDENCE = {
  atom: 5,
  unary: 4,
  and: 3,
  or: 2,
  implies: 1,
  since: 1,
} as const

function wrap(rendered: string, inner: number, outer: number): string {
  return inner < outer ? `(${rendered})` : rendered
}

/** Unary operators read as `OP operand` over an atom and `OP(operand)` over anything else, which is what makes `G(p -> F<=20 q)` come out verbatim. */
function unary(symbol: string, operand: Formula): string {
  return operand.kind === 'atom' ? `${symbol} ${render(operand, 0)}` : `${symbol}(${render(operand, 0)})`
}

function render(formula: Formula, outer: number): string {
  switch (formula.kind) {
    case 'atom':
      return formula.prop.name
    case 'not':
      return formula.operand.kind === 'atom'
        ? `!${render(formula.operand, 0)}`
        : `!(${render(formula.operand, 0)})`
    case 'and':
      return wrap(
        formula.operands.map((operand) => render(operand, PRECEDENCE.and)).join(' & '),
        PRECEDENCE.and,
        outer,
      )
    case 'or':
      return wrap(
        formula.operands.map((operand) => render(operand, PRECEDENCE.or)).join(' | '),
        PRECEDENCE.or,
        outer,
      )
    case 'implies':
      return wrap(
        `${render(formula.antecedent, PRECEDENCE.implies + 1)} -> ${render(formula.consequent, PRECEDENCE.implies)}`,
        PRECEDENCE.implies,
        outer,
      )
    case 'always':
      return unary('G', formula.operand)
    case 'prev':
      return unary('Y', formula.operand)
    case 'once':
      return unary('O', formula.operand)
    case 'historically':
      return unary('H', formula.operand)
    case 'next':
      return unary('X', formula.operand)
    case 'eventually':
      return unary(`F<=${formula.within}`, formula.operand)
    case 'since':
      return wrap(
        `${render(formula.left, PRECEDENCE.since + 1)} S ${render(formula.right, PRECEDENCE.since + 1)}`,
        PRECEDENCE.since,
        outer,
      )
  }
}

/** Renders a formula in standard temporal-logic notation: `G`, `F<=k`, `X`, `Y`, `O`, `H`, `S`, with `!`, `&`, `|`, `->` (DESIGN §7). */
export function describeFormula(formula: Formula): string {
  return render(formula, 0)
}
