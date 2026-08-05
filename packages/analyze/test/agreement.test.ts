import { checkTrace, LTL, P } from '@rhysbalevicius/ltl-core'
import type { Formula, MonitorSpec, TraceEvent } from '@rhysbalevicius/ltl-core'
import { describe, expect, it } from 'vitest'
import { ABSENT, alphabetOf, OTHER } from '../src/alphabet.js'
import { encode } from '../src/encode.js'
import type { Assignment } from '../src/ir.js'
import { evaluate } from '../src/ir.js'

const a = P.toolCall('a')
const b = P.toolResult('b')
const c = P.toolCall('c')

function specOf(formula: Formula): MonitorSpec {
  return { rules: [{ id: 'R', description: 'r', formula }] }
}

/** Every event the alphabet can distinguish, plus one the rule set has no name for. */
const VOCABULARY: readonly (Omit<TraceEvent, 'runId' | 'seq' | 'ts'> | undefined)[] = [
  { kind: 'tool.call', name: 'a' },
  { kind: 'tool.call', name: 'c' },
  { kind: 'tool.result', name: 'b' },
  { kind: 'tool.call' },
  { kind: 'run.finish' },
]

function traces(length: number): TraceEvent[][] {
  if (length === 0) return [[]]
  return traces(length - 1).flatMap((prefix) =>
    VOCABULARY.filter((entry): entry is Omit<TraceEvent, 'runId' | 'seq' | 'ts'> => entry !== undefined).map(
      (entry) => [...prefix, { runId: 'r', seq: prefix.length, ts: prefix.length, ...entry }],
    ),
  )
}

function assignmentFor(encoding: ReturnType<typeof encode>, events: readonly TraceEvent[]): Assignment {
  const ints = new Map<string, number>()
  const reals = new Map<string, number>()

  for (let i = 0; i < encoding.horizon; i += 1) {
    const event = events[i] as TraceEvent
    const kind = encoding.alphabet.kinds.indexOf(event.kind)
    ints.set(`k${i}`, kind < 0 ? OTHER : kind)
    const name = event.name === undefined ? ABSENT : encoding.alphabet.names.indexOf(event.name)
    ints.set(`n${i}`, name < 0 ? OTHER : name)
  }

  return { bools: new Map(), ints, reals }
}

/** What the engine says about a completed run over these events. */
function engineSatisfied(spec: MonitorSpec, events: readonly TraceEvent[]): boolean {
  const statuses = new Map<string, string>()
  for (const verdict of checkTrace(spec, events, 'completed')) statuses.set(verdict.rule.id, verdict.status)
  return (statuses.get('R') ?? 'satisfied') === 'satisfied'
}

const FORMULAS: readonly [string, Formula][] = [
  ['G(!a)', LTL.always(LTL.not(a))],
  ['G(a -> O b)', LTL.always(LTL.implies(a, LTL.once(b)))],
  ['G(a -> H b)', LTL.always(LTL.implies(a, LTL.historically(b)))],
  ['G(a -> Y b)', LTL.always(LTL.implies(a, LTL.prev(b)))],
  ['G(a -> X b)', LTL.always(LTL.implies(a, LTL.next(b)))],
  ['G(a -> F<=1 b)', LTL.always(LTL.implies(a, LTL.eventually(b, { within: 1 })))],
  ['G(a -> F<=2 b)', LTL.always(LTL.implies(a, LTL.eventually(b, { within: 2 })))],
  ['G(a -> (b S c))', LTL.always(LTL.implies(a, LTL.since(b, c)))],
  ['G(O c -> !a)', LTL.always(LTL.implies(LTL.once(c), LTL.not(a)))],
  ['G((a | c) -> O b)', LTL.always(LTL.implies(LTL.or(a, c), LTL.once(b)))],
  ['G(a -> (O b & !c))', LTL.always(LTL.implies(a, LTL.and(LTL.once(b), LTL.not(c))))],
  ['G(!a) nested', LTL.always(LTL.not(LTL.and(a, LTL.not(LTL.once(b)))))],
]

/**
 * The property the package rests on, checked exhaustively rather than by example.
 *
 * The encoder restates the engine's recurrence as constraints. Nothing about that is obviously true, so every trace the
 * alphabet can express, at every length up to four, is read both ways and the answers are compared. A single disagreement
 * would mean an analysis could call a rule vacuous when it is not.
 */
describe('the encoding and the engine agree on every trace', () => {
  it.each(FORMULAS)('for %s', (label, formula) => {
    const spec = specOf(formula)

    for (let horizon = 1; horizon <= 4; horizon += 1) {
      const encoding = encode(alphabetOf(spec), horizon)
      const holds = encoding.holds(formula)

      for (const events of traces(horizon)) {
        const byEncoding = evaluate(holds, assignmentFor(encoding, events))
        const byEngine = engineSatisfied(spec, events)
        expect(
          byEncoding,
          `${label} disagreed at horizon ${horizon} on ${events.map((e) => `${e.kind}:${e.name ?? '-'}`).join(' ')}`,
        ).toBe(byEngine)
      }
    }
  })

  it('covers enough traces to mean something', () => {
    expect(traces(4)).toHaveLength(5 ** 4)
    expect(traces(4).some((events) => events.every((event) => event.name === 'a'))).toBe(true)
  })
})
