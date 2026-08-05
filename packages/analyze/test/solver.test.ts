import { LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { Formula, MonitorSpec } from '@rhysbalevicius/ltl-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { alphabetOf } from '../src/alphabet.js'
import { encode } from '../src/encode.js'
import type { Problem } from '../src/ir.js'
import { solveByEnumeration } from '../src/reference.js'
import type { Solver } from '../src/reference.js'
import { openSolver } from '../src/solve.js'
import type { Z3Session } from '../src/solve.js'

let session: Z3Session
let z3: Solver

beforeAll(async () => {
  session = await openSolver()
  z3 = session.solve
}, 60_000)

afterAll(() => {
  session?.close()
})

const a = P.toolCall('a')
const b = P.toolResult('b')

function problemFor(formulas: readonly Formula[], horizon: number, negateLast = false): Problem {
  const spec: MonitorSpec = { rules: formulas.map((formula, index) => ({ id: `R${index}`, description: 'r', formula })) }
  const encoding = encode(alphabetOf(spec), horizon)
  const assertions = formulas.map((formula, index) =>
    negateLast && index === formulas.length - 1
      ? { t: 'not' as const, a: encoding.holds(formula) }
      : encoding.holds(formula),
  )
  return { declarations: encoding.declarations, assertions: [...encoding.wellFormed, ...assertions] }
}

/**
 * The solver is only trusted as far as the reference agrees with it.
 *
 * Both decide the same fragment, so on anything the reference can still enumerate they must return the same verdict. A
 * disagreement means one of the two backends is wrong, and the reference is the one that has been checked against the engine
 * trace by trace.
 */
describe('z3 and the exhaustive reference return the same verdicts', () => {
  const cases: readonly [string, Formula[], boolean][] = [
    ['a satisfiable safety rule', [LTL.always(LTL.not(a))], false],
    ['a rule and its negation', [LTL.always(LTL.not(a)), LTL.always(LTL.not(a))], true],
    ['a contradiction in one rule', [LTL.always(LTL.and(a, LTL.not(a)))], false],
    ['two rules that can hold together', [LTL.always(LTL.not(a)), LTL.always(LTL.implies(b, LTL.once(b)))], false],
    [
      'two rules that cannot',
      [LTL.always(LTL.implies(a, LTL.once(b))), LTL.always(LTL.and(a, LTL.not(LTL.once(b))))],
      false,
    ],
    ['a bounded response', [LTL.always(LTL.implies(a, LTL.eventually(b, { within: 2 })))], false],
    ['a bounded response, negated', [LTL.always(LTL.implies(a, LTL.eventually(b, { within: 2 })))], true],
    ['a next obligation, negated', [LTL.always(LTL.implies(a, LTL.next(b)))], true],
  ]

  it.each(cases)('agree on %s', async (_label, formulas, negate) => {
    for (const horizon of [2, 3]) {
      const problem = problemFor(formulas, horizon, negate)
      const reference = await solveByEnumeration(problem)
      const solved = await z3(problem)
      expect(solved.status, `${_label} at horizon ${horizon}`).toBe(reference.status)
    }
  }, 60_000)
})

describe('the solver reaches problems the reference cannot', () => {
  it('settles a rule set whose space is far too large to enumerate', async () => {
    const spec: MonitorSpec = {
      rules: [
        Presets.requireBefore('transferFunds', 'checkBalance', { id: 'SEC-01' }),
        Presets.respondWithin(P.toolCall(), P.toolResult(), { id: 'OPS-01', within: 6 }),
        { id: 'SAFE-01', description: 'no drops', formula: LTL.always(LTL.not(P.toolCall('dropTable'))) },
      ],
    }
    const encoding = encode(alphabetOf(spec), 8)
    const problem: Problem = {
      declarations: encoding.declarations,
      assertions: [...encoding.wellFormed, ...spec.rules.map((rule) => encoding.holds(rule.formula))],
    }

    expect((await solveByEnumeration(problem)).status).toBe('unknown')
    expect((await z3(problem)).status).toBe('sat')
  }, 60_000)
})
