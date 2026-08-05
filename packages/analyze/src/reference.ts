import type { Assignment, Problem, Term } from './ir.js'
import { evaluate, variablesOf } from './ir.js'

export type Verdict =
  | { status: 'sat'; assignment: Assignment }
  | { status: 'unsat' }
  | { status: 'unknown'; reason: string }

export type Solver = (problem: Problem) => Promise<Verdict>

/**
 * The candidate values a real variable has to be tried at.
 *
 * Every comparison is against a literal, so the ordering of a variable relative to those literals is all that can matter. One
 * point below the smallest, one above the largest, and each literal itself covers every distinguishable case.
 */
function candidates(id: string, assertions: readonly Term[]): number[] {
  const literals = new Set<number>()
  const walk = (term: Term): void => {
    if (term.t === 'cmp' && term.id === id) literals.add(term.value)
    else if (term.t === 'not') walk(term.a)
    else if (term.t === 'and' || term.t === 'or') for (const x of term.xs) walk(x)
  }
  for (const assertion of assertions) walk(assertion)

  if (literals.size === 0) return [0]
  const sorted = [...literals].sort((a, b) => a - b)
  const points = new Set<number>(sorted)
  points.add((sorted[0] as number) - 1)
  points.add((sorted.at(-1) as number) + 1)
  for (let index = 1; index < sorted.length; index += 1) {
    points.add(((sorted[index - 1] as number) + (sorted[index] as number)) / 2)
  }
  return [...points].sort((a, b) => a - b)
}

/** Refuse rather than grind: an exhaustive search is only honest while the space stays small. */
const LIMIT = 2_000_000

/**
 * Decides a problem by trying every distinguishable assignment.
 *
 * This is the reference the solver is checked against rather than the way anything is meant to be run: it is exact for the
 * fragment the encoder emits — finite integer domains and comparisons against literals — and it needs no wasm, which is what
 * makes it usable as an oracle in tests.
 */
export const solveByEnumeration: Solver = async (problem: Problem): Promise<Verdict> => {
  const { declarations, assertions } = problem
  const used = new Set<string>()
  for (const assertion of assertions) variablesOf(assertion, used)

  const bools = declarations.bools.filter((id) => used.has(id))
  const ints = declarations.ints.filter((entry) => used.has(entry.id))
  const reals = declarations.reals.filter((id) => used.has(id))
  const realPoints = new Map(reals.map((id) => [id, candidates(id, assertions)]))

  const size =
    2 ** bools.length *
    ints.reduce((total, entry) => total * (entry.hi - entry.lo + 1), 1) *
    reals.reduce((total, id) => total * (realPoints.get(id)?.length ?? 1), 1)

  if (!Number.isFinite(size) || size > LIMIT) {
    return { status: 'unknown', reason: `the search space is ${size} assignments, over the limit of ${LIMIT}` }
  }

  const boolValues = new Map<string, boolean>()
  const intValues = new Map<string, number>()
  const realValues = new Map<string, number>()

  const holds = (): boolean => {
    const assignment: Assignment = { bools: boolValues, ints: intValues, reals: realValues }
    return assertions.every((assertion) => evaluate(assertion, assignment))
  }

  const search = (depth: number): Assignment | undefined => {
    if (depth < bools.length) {
      const id = bools[depth] as string
      for (const value of [false, true]) {
        boolValues.set(id, value)
        const found = search(depth + 1)
        if (found !== undefined) return found
      }
      boolValues.delete(id)
      return undefined
    }

    const intDepth = depth - bools.length
    if (intDepth < ints.length) {
      const entry = ints[intDepth] as { id: string; lo: number; hi: number }
      for (let value = entry.lo; value <= entry.hi; value += 1) {
        intValues.set(entry.id, value)
        const found = search(depth + 1)
        if (found !== undefined) return found
      }
      intValues.delete(entry.id)
      return undefined
    }

    const realDepth = intDepth - ints.length
    if (realDepth < reals.length) {
      const id = reals[realDepth] as string
      for (const value of realPoints.get(id) ?? [0]) {
        realValues.set(id, value)
        const found = search(depth + 1)
        if (found !== undefined) return found
      }
      realValues.delete(id)
      return undefined
    }

    return holds()
      ? { bools: new Map(boolValues), ints: new Map(intValues), reals: new Map(realValues) }
      : undefined
  }

  const assignment = search(0)
  return assignment === undefined ? { status: 'unsat' } : { status: 'sat', assignment }
}
