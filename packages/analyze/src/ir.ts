/**
 * A tiny constraint language sitting between the formula encoder and the solver.
 *
 * Keeping the encoding solver-agnostic buys two things: the encoder is testable without a solver at all, and a model the
 * solver returns can be checked against the same constraints by an independent evaluator before anything is believed.
 */
export type Term =
  | { t: 'const'; value: boolean }
  | { t: 'bool'; id: string }
  | { t: 'not'; a: Term }
  | { t: 'and'; xs: readonly Term[] }
  | { t: 'or'; xs: readonly Term[] }
  /** An integer variable equal to a literal. */
  | { t: 'eq'; id: string; value: number }
  /** A real variable compared against a literal. */
  | { t: 'cmp'; id: string; op: '>' | '>=' | '<' | '<='; value: number }

export type Declarations = {
  bools: readonly string[]
  ints: readonly { id: string; lo: number; hi: number }[]
  reals: readonly string[]
}

export type Problem = {
  declarations: Declarations
  /** Every constraint that must hold; the conjunction is the query. */
  assertions: readonly Term[]
}

export const TRUE: Term = { t: 'const', value: true }
export const FALSE: Term = { t: 'const', value: false }

export function bool(id: string): Term {
  return { t: 'bool', id }
}

export function not(a: Term): Term {
  if (a.t === 'const') return a.value ? FALSE : TRUE
  if (a.t === 'not') return a.a
  return { t: 'not', a }
}

export function and(...xs: readonly Term[]): Term {
  const flat = xs.flatMap((x) => (x.t === 'and' ? x.xs : [x]))
  if (flat.some((x) => x.t === 'const' && !x.value)) return FALSE
  const kept = flat.filter((x) => !(x.t === 'const' && x.value))
  if (kept.length === 0) return TRUE
  return kept.length === 1 ? (kept[0] as Term) : { t: 'and', xs: kept }
}

export function or(...xs: readonly Term[]): Term {
  const flat = xs.flatMap((x) => (x.t === 'or' ? x.xs : [x]))
  if (flat.some((x) => x.t === 'const' && x.value)) return TRUE
  const kept = flat.filter((x) => !(x.t === 'const' && !x.value))
  if (kept.length === 0) return FALSE
  return kept.length === 1 ? (kept[0] as Term) : { t: 'or', xs: kept }
}

export function implies(a: Term, b: Term): Term {
  return or(not(a), b)
}

export function eq(id: string, value: number): Term {
  return { t: 'eq', id, value }
}

export function cmp(id: string, op: '>' | '>=' | '<' | '<=', value: number): Term {
  return { t: 'cmp', id, op, value }
}

export type Assignment = {
  bools: ReadonlyMap<string, boolean>
  ints: ReadonlyMap<string, number>
  reals: ReadonlyMap<string, number>
}

/**
 * Reads a term under a concrete assignment.
 *
 * This is the independent check on whatever the solver hands back: a model is only used once it has been re-evaluated here,
 * so an encoding bug becomes a refusal rather than a wrong answer.
 */
export function evaluate(term: Term, assignment: Assignment): boolean {
  switch (term.t) {
    case 'const':
      return term.value
    case 'bool':
      return assignment.bools.get(term.id) ?? false
    case 'not':
      return !evaluate(term.a, assignment)
    case 'and':
      return term.xs.every((x) => evaluate(x, assignment))
    case 'or':
      return term.xs.some((x) => evaluate(x, assignment))
    case 'eq':
      return (assignment.ints.get(term.id) ?? Number.NaN) === term.value
    case 'cmp': {
      const value = assignment.reals.get(term.id)
      if (value === undefined) return false
      if (term.op === '>') return value > term.value
      if (term.op === '>=') return value >= term.value
      if (term.op === '<') return value < term.value
      return value <= term.value
    }
  }
}

/** Every variable a term reads, so a model can be decoded without carrying the declarations around. */
export function variablesOf(term: Term, into: Set<string> = new Set()): Set<string> {
  switch (term.t) {
    case 'bool':
    case 'eq':
    case 'cmp':
      into.add(term.id)
      return into
    case 'not':
      return variablesOf(term.a, into)
    case 'and':
    case 'or':
      for (const x of term.xs) variablesOf(x, into)
      return into
    default:
      return into
  }
}
