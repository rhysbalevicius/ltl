import type { Formula, FormulaKind } from './formula.js'

const PRECEDENCE = {
  atom: 5,
  unary: 4,
  and: 3,
  or: 2,
  implies: 1,
  since: 1,
} as const

export type FormulaSpan = {
  /** Offset of this subformula's first character in the rendered text. */
  start: number
  /** Offset one past its last character. */
  end: number
  kind: FormulaKind
  /** Dotted path from the root, matching the paths validation reports. */
  path: string
  text: string
}

export type RenderedFormula = {
  text: string
  spans: readonly FormulaSpan[]
}

type Frame = {
  path: string
  start: number
  spans: FormulaSpan[]
}

function record(formula: Formula, frame: Frame, text: string): string {
  frame.spans.push({ start: frame.start, end: frame.start + text.length, kind: formula.kind, path: frame.path, text })
  return text
}

/** Renders `operand` after a prefix operator, parenthesising anything that is not a bare atom. */
function unary(formula: Formula, symbol: string, operand: Formula, frame: Frame, separator: ' ' | '' = ' '): string {
  const bare = operand.kind === 'atom'
  const lead = bare ? `${symbol}${separator}` : `${symbol}(`
  const inner = build(operand, 0, `${frame.path}.operand`, frame.start + lead.length, frame.spans)
  return record(formula, frame, bare ? `${lead}${inner}` : `${lead}${inner})`)
}

function infix(
  formula: Formula,
  precedence: number,
  outer: number,
  parts: readonly (readonly [path: string, node: Formula, precedence: number])[],
  separator: string,
  frame: Frame,
): string {
  const wrapped = precedence < outer
  let cursor = frame.start + (wrapped ? 1 : 0)
  const rendered: string[] = []

  for (const [segment, node, childPrecedence] of parts) {
    const text = build(node, childPrecedence, `${frame.path}.${segment}`, cursor, frame.spans)
    rendered.push(text)
    cursor += text.length + separator.length
  }

  const inner = rendered.join(separator)
  return record(formula, frame, wrapped ? `(${inner})` : inner)
}

function build(formula: Formula, outer: number, path: string, start: number, spans: FormulaSpan[]): string {
  const frame: Frame = { path, start, spans }

  switch (formula.kind) {
    case 'atom':
      return record(formula, frame, formula.prop.name)
    case 'not':
      return unary(formula, '!', formula.operand, frame, '')
    case 'always':
      return unary(formula, 'G', formula.operand, frame)
    case 'prev':
      return unary(formula, 'Y', formula.operand, frame)
    case 'once':
      return unary(formula, 'O', formula.operand, frame)
    case 'historically':
      return unary(formula, 'H', formula.operand, frame)
    case 'next':
      return unary(formula, 'X', formula.operand, frame)
    case 'eventually':
      return unary(formula, `F<=${formula.within}`, formula.operand, frame)
    case 'and':
      return infix(
        formula,
        PRECEDENCE.and,
        outer,
        formula.operands.map((operand, index) => [`operands[${index}]`, operand, PRECEDENCE.and] as const),
        ' & ',
        frame,
      )
    case 'or':
      return infix(
        formula,
        PRECEDENCE.or,
        outer,
        formula.operands.map((operand, index) => [`operands[${index}]`, operand, PRECEDENCE.or] as const),
        ' | ',
        frame,
      )
    case 'implies':
      return infix(
        formula,
        PRECEDENCE.implies,
        outer,
        [
          ['antecedent', formula.antecedent, PRECEDENCE.implies + 1],
          ['consequent', formula.consequent, PRECEDENCE.implies],
        ],
        ' -> ',
        frame,
      )
    case 'since':
      return infix(
        formula,
        PRECEDENCE.since,
        outer,
        [
          ['left', formula.left, PRECEDENCE.since + 1],
          ['right', formula.right, PRECEDENCE.since + 1],
        ],
        ' S ',
        frame,
      )
    case 'quantified': {
      if (!('sub' in formula)) {
        const lead = `${formula.op === 'AU' ? 'A' : 'E'}[`
        const left = build(formula.left, 0, `${path}.left`, start + lead.length, spans)
        const right = build(formula.right, 0, `${path}.right`, start + lead.length + left.length + ' U '.length, spans)
        return record(formula, frame, `${lead}${left} U ${right}]`)
      }
      // Quantifiers chain without parentheses over an atom or another unary quantifier, so `AG EF p` reads as written;
      // anything with internal structure keeps its parentheses, so `AG(p -> EF q)` reads as written too.
      const sub = formula.sub
      const bare = sub.kind === 'atom' || (sub.kind === 'quantified' && sub.op !== 'AU' && sub.op !== 'EU')
      const lead = bare ? `${formula.op} ` : `${formula.op}(`
      const inner = build(sub, 0, `${path}.sub`, start + lead.length, spans)
      return record(formula, frame, bare ? `${lead}${inner}` : `${lead}${inner})`)
    }
  }
}

/**
 * Renders a formula in standard temporal-logic notation together with the character span of every subformula.
 *
 * The spans are what lets a viewer highlight the failing subterm inside the rendered property rather than printing it twice.
 */
export function renderFormula(formula: Formula, path = 'formula'): RenderedFormula {
  const spans: FormulaSpan[] = []
  const text = build(formula, 0, path, 0, spans)
  return { text, spans: spans.sort((a, b) => a.start - b.start || b.end - a.end) }
}

/** Standard notation alone: `G`, `F<=k`, `X`, `Y`, `O`, `H`, `S`, with `!`, `&`, `|`, `->`. */
export function describeFormula(formula: Formula): string {
  return build(formula, 0, 'formula', 0, [])
}
