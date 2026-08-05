import type { Assignment, Problem, Term } from './ir.js'
import { variablesOf } from './ir.js'
import type { Solver, Verdict } from './reference.js'

/** The shape of the solver this package uses, declared here so nothing else has to know what wasm looks like. */
type Z3Bool = {
  not: () => Z3Bool
  and: (other: Z3Bool) => Z3Bool
  or: (other: Z3Bool) => Z3Bool
}

type Z3Arith = {
  ge: (value: number) => Z3Bool
  le: (value: number) => Z3Bool
  gt: (value: number) => Z3Bool
  lt: (value: number) => Z3Bool
  eq: (value: number) => Z3Bool
}

type Z3Model = { eval: (term: unknown) => { toString: () => string; asNumber?: () => number; value?: () => bigint } }

type Z3Solver = {
  add: (...terms: Z3Bool[]) => void
  check: () => Promise<'sat' | 'unsat' | 'unknown'>
  model: () => Z3Model
  set: (key: string, value: unknown) => void
}

type Z3Context = {
  Bool: { const: (id: string) => Z3Bool; val: (value: boolean) => Z3Bool }
  Int: { const: (id: string) => Z3Arith }
  Real: { const: (id: string) => Z3Arith }
  Solver: new () => Z3Solver
  isTrue: (term: unknown) => boolean
}

export type Z3Session = {
  solve: Solver
  /** Releases the solver's worker threads; without this the process will not exit. */
  close(): void
}

export class SolverUnavailable extends Error {
  constructor(cause: unknown) {
    super(
      `z3-solver could not be loaded: ${cause instanceof Error ? cause.message : String(cause)}. ` +
        'Install it alongside this package to run the analyses.',
    )
    this.name = 'SolverUnavailable'
  }
}

/**
 * Opens a solver session, loading the wasm only when one is actually wanted.
 *
 * The import is dynamic because the solver is never on the runtime path: a rule set is checked at CI time, and a project that
 * only guards runs should not pay for a megabyte of wasm it will never call. Loading it here is also what keeps the failure
 * legible — an install without the solver gets a sentence rather than a module-resolution stack.
 */
export async function openSolver(): Promise<Z3Session> {
  let loaded
  try {
    loaded = (await import('z3-solver')) as unknown as {
      init: () => Promise<{ Context: (name: string) => Z3Context; em: { PThread: { terminateAllThreads: () => void } } }>
    }
  } catch (error) {
    throw new SolverUnavailable(error)
  }

  const { Context, em } = await loaded.init()
  const Z3 = Context('ltl')

  const solve: Solver = async (problem: Problem): Promise<Verdict> => {
    const used = new Set<string>()
    for (const assertion of problem.assertions) variablesOf(assertion, used)

    const bools = new Map<string, Z3Bool>()
    const ints = new Map<string, Z3Arith>()
    const reals = new Map<string, Z3Arith>()

    const solver = new Z3.Solver()

    for (const id of problem.declarations.bools) {
      if (used.has(id)) bools.set(id, Z3.Bool.const(id))
    }
    for (const entry of problem.declarations.ints) {
      if (!used.has(entry.id)) continue
      const variable = Z3.Int.const(entry.id)
      ints.set(entry.id, variable)
      solver.add(variable.ge(entry.lo), variable.le(entry.hi))
    }
    for (const id of problem.declarations.reals) {
      if (used.has(id)) reals.set(id, Z3.Real.const(id))
    }

    const translate = (term: Term): Z3Bool => {
      switch (term.t) {
        case 'const':
          return Z3.Bool.val(term.value)
        case 'bool': {
          const variable = bools.get(term.id) ?? Z3.Bool.const(term.id)
          bools.set(term.id, variable)
          return variable
        }
        case 'not':
          return translate(term.a).not()
        case 'and':
          return term.xs.map(translate).reduce((left, right) => left.and(right), Z3.Bool.val(true))
        case 'or':
          return term.xs.map(translate).reduce((left, right) => left.or(right), Z3.Bool.val(false))
        case 'eq': {
          const variable = ints.get(term.id)
          if (variable === undefined) return Z3.Bool.val(false)
          return variable.eq(term.value)
        }
        case 'cmp': {
          const variable = reals.get(term.id)
          if (variable === undefined) return Z3.Bool.val(false)
          if (term.op === '>') return variable.gt(term.value)
          if (term.op === '>=') return variable.ge(term.value)
          if (term.op === '<') return variable.lt(term.value)
          return variable.le(term.value)
        }
      }
    }

    for (const assertion of problem.assertions) solver.add(translate(assertion))

    const status = await solver.check()
    if (status === 'unsat') return { status: 'unsat' }
    if (status === 'unknown') return { status: 'unknown', reason: 'the solver did not settle the question' }

    const model = solver.model()
    const assignment: Assignment = {
      bools: new Map([...bools.entries()].map(([id, variable]) => [id, Z3.isTrue(model.eval(variable))])),
      ints: new Map(
        [...ints.entries()].map(([id, variable]) => [id, Number(model.eval(variable).value?.() ?? 0n)]),
      ),
      reals: new Map(
        [...reals.entries()].map(([id, variable]) => [id, model.eval(variable).asNumber?.() ?? 0]),
      ),
    }

    return { status: 'sat', assignment }
  }

  return {
    solve,
    close: () => em.PThread.terminateAllThreads(),
  }
}
