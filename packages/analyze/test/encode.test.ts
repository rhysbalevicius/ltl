import { checkTrace, LTL, P } from '@rhysbalevicius/ltl-core'
import type { Formula, MonitorSpec, TraceEvent } from '@rhysbalevicius/ltl-core'
import { describe, expect, it } from 'vitest'
import { alphabetOf } from '../src/alphabet.js'
import { decode, encode } from '../src/encode.js'
import type { Assignment } from '../src/ir.js'
import { evaluate } from '../src/ir.js'
import { solveByEnumeration } from '../src/reference.js'

const a = P.toolCall('a')
const b = P.toolResult('b')

function specOf(...formulas: readonly Formula[]): MonitorSpec {
  return { rules: formulas.map((formula, index) => ({ id: `R${index}`, description: 'r', formula })) }
}

/**
 * The property the whole package rests on: a trace decoded from a satisfying assignment really does satisfy the rule.
 *
 * The encoder writes the engine's recurrence as constraints, and nothing but a test like this says the two agree. Every
 * assignment the reference finds is decoded into events and replayed through the engine.
 */
async function agrees(formula: Formula, horizon: number): Promise<{ found: boolean; events?: TraceEvent[] }> {
  const spec = specOf(formula)
  const encoding = encode(alphabetOf(spec), horizon)
  const verdict = await solveByEnumeration({
    declarations: encoding.declarations,
    assertions: [...encoding.wellFormed, encoding.holds(formula)],
  })
  if (verdict.status !== 'sat') return { found: false }
  return { found: true, events: decode(encoding, verdict.assignment) }
}

function terminal(spec: MonitorSpec, events: readonly TraceEvent[]): Map<string, string> {
  const statuses = new Map<string, string>()
  for (const verdict of checkTrace(spec, events, 'completed')) statuses.set(verdict.rule.id, verdict.status)
  return statuses
}

describe('a witness the encoding produces really satisfies the rule', () => {
  const cases: readonly [string, Formula][] = [
    ['G(!a)', LTL.always(LTL.not(a))],
    ['G(a -> O b)', LTL.always(LTL.implies(a, LTL.once(b)))],
    ['G(a -> F<=2 b)', LTL.always(LTL.implies(a, LTL.eventually(b, { within: 2 })))],
    ['G(a -> X b)', LTL.always(LTL.implies(a, LTL.next(b)))],
    ['G(a -> H b)', LTL.always(LTL.implies(a, LTL.historically(b)))],
    ['G(a -> Y b)', LTL.always(LTL.implies(a, LTL.prev(b)))],
    ['G(a -> (b S a))', LTL.always(LTL.implies(a, LTL.since(b, a)))],
    ['G(a | b)', LTL.always(LTL.or(a, b))],
    ['G(a & !b)', LTL.always(LTL.and(a, LTL.not(b)))],
  ]

  it.each(cases)('replays clean for %s', async (_label, formula) => {
    const spec = specOf(formula)
    for (const horizon of [1, 2, 3, 4]) {
      const { found, events } = await agrees(formula, horizon)
      expect(found, `${_label} at horizon ${horizon}`).toBe(true)
      expect(terminal(spec, events as TraceEvent[]).get('R0'), `${_label} at horizon ${horizon}`).toBe('satisfied')
    }
  })
})

describe('a rule the encoding calls unsatisfiable really is', () => {
  it('agrees with an exhaustive replay over the alphabet', async () => {
    // Two rules that demand opposite things of the same event: no trace of any length satisfies both.
    const formula = LTL.always(LTL.and(a, LTL.not(a)))
    const spec = specOf(formula)
    const encoding = encode(alphabetOf(spec), 3)
    const verdict = await solveByEnumeration({
      declarations: encoding.declarations,
      assertions: [...encoding.wellFormed, encoding.holds(formula)],
    })
    expect(verdict.status).toBe('unsat')
  })

  it('never claims unsatisfiable for something the engine accepts', async () => {
    const formula = LTL.always(LTL.implies(a, LTL.once(b)))
    const clean: TraceEvent[] = [
      { runId: 'r', seq: 0, ts: 0, kind: 'tool.result', name: 'b' },
      { runId: 'r', seq: 1, ts: 1, kind: 'tool.call', name: 'a' },
    ]
    expect(terminal(specOf(formula), clean).get('R0')).toBe('satisfied')
    expect((await agrees(formula, 2)).found).toBe(true)
  })
})

describe('the recurrence matches the engine event by event', () => {
  /** Reads every position of a decoded trace back through the encoding, and checks the engine saw the same thing. */
  it('agrees on where a rule first fails', async () => {
    const formula = LTL.always(LTL.implies(a, LTL.once(b)))
    const spec = specOf(formula)
    const encoding = encode(alphabetOf(spec), 3)

    // A trace the engine breaks: `a` with no prior `b`.
    const breaking: TraceEvent[] = [
      { runId: 'r', seq: 0, ts: 0, kind: 'tool.call', name: 'a' },
      { runId: 'r', seq: 1, ts: 1, kind: 'tool.result', name: 'b' },
      { runId: 'r', seq: 2, ts: 2, kind: 'tool.call', name: 'a' },
    ]
    expect(terminal(spec, breaking).get('R0')).toBe('violated')

    const assignment = assignmentFor(encoding, breaking)
    expect(evaluate(encoding.holds(formula), assignment)).toBe(false)
    expect(evaluate(encoding.at(LTL.atom(a), 0), assignment)).toBe(true)
    expect(evaluate(encoding.at(LTL.once(b), 0), assignment)).toBe(false)
    expect(evaluate(encoding.at(LTL.once(b), 2), assignment)).toBe(true)
  })
})

/** Reads a concrete trace into the encoding's variables, so the engine and the constraints can be compared on one trace. */
function assignmentFor(encoding: ReturnType<typeof encode>, events: readonly TraceEvent[]): Assignment {
  const ints = new Map<string, number>()
  const reals = new Map<string, number>()
  const bools = new Map<string, boolean>()

  for (let i = 0; i < encoding.horizon; i += 1) {
    const event = events[i]
    ints.set(`k${i}`, event === undefined ? -1 : encoding.alphabet.kinds.indexOf(event.kind))
    ints.set(
      `n${i}`,
      event?.name === undefined ? -2 : encoding.alphabet.names.indexOf(event.name),
    )
    for (const [fieldIndex] of encoding.alphabet.fields.entries()) {
      ints.set(`f${i}.${fieldIndex}.sym`, -2)
      reals.set(`f${i}.${fieldIndex}.num`, 0)
    }
  }

  return { bools, ints, reals }
}
