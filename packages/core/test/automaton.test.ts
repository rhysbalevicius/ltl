import { describe, expect, it } from 'vitest'
import {
  compileFormula,
  describeFormula,
  evaluatePast,
  EXTREME_BOUND_THRESHOLD,
  initialState,
  inspectAutomaton,
  LTL,
  P,
  resolveAutomaton,
  stepAutomaton,
  validateFormula,
} from '../src/index.js'
import type { AutomatonState, AutomatonVerdict, Formula, Program, TraceEvent } from '../src/index.js'

const a = P.toolCall('a')
const b = P.toolCall('b')

/** Builds a trace from a compact script: each character names the tool called at that event. */
function trace(script: string): TraceEvent[] {
  return [...script].map((name, seq) => ({ runId: 'run-1', seq, ts: seq, kind: 'tool.call' as const, name }))
}

function run(formula: Formula, script: string): { verdicts: AutomatonVerdict[]; program: Program; state: AutomatonState } {
  const program = compileFormula(formula)
  let state = initialState(program)
  const verdicts: AutomatonVerdict[] = []
  for (const event of trace(script)) {
    const outcome = stepAutomaton(program, state, event)
    state = outcome.state
    verdicts.push(outcome.verdict)
  }
  return { verdicts, program, state }
}

function statuses(formula: Formula, script: string): string[] {
  return run(formula, script).verdicts.map((verdict) =>
    verdict.leaning === undefined ? verdict.status : `${verdict.status}:${verdict.leaning}`,
  )
}

describe('past-time recurrence', () => {
  it('prev is false at the first event and lags by one thereafter', () => {
    expect(evaluatePast(LTL.prev(a), trace('abaab'))).toEqual([false, true, false, true, true])
  })

  it('once latches on and stays on', () => {
    expect(evaluatePast(LTL.once(a), trace('bbabb'))).toEqual([false, false, true, true, true])
    expect(evaluatePast(LTL.once(a), trace('bbbbb'))).toEqual([false, false, false, false, false])
  })

  it('historically starts true and latches off', () => {
    expect(evaluatePast(LTL.historically(a), trace('aaaba'))).toEqual([true, true, true, false, false])
    expect(evaluatePast(LTL.historically(a), trace('baaaa'))).toEqual([false, false, false, false, false])
  })

  it('since holds once the right side fires and the left keeps holding', () => {
    // a S b: b happened, and a has held at every event after it.
    expect(evaluatePast(LTL.since(a, b), trace('baab'))).toEqual([true, true, true, true])
    expect(evaluatePast(LTL.since(a, b), trace('baba'))).toEqual([true, true, true, true])
    expect(evaluatePast(LTL.since(a, b), trace('abca'))).toEqual([false, true, false, false])
    expect(evaluatePast(LTL.since(a, b), trace('aaaa'))).toEqual([false, false, false, false])
  })

  it('composes the boolean connectives over the recurrence', () => {
    expect(evaluatePast(LTL.and(LTL.once(a), LTL.once(b)), trace('abba'))).toEqual([false, true, true, true])
    expect(evaluatePast(LTL.or(a, b), trace('acb'))).toEqual([true, false, true])
    expect(evaluatePast(LTL.not(LTL.once(a)), trace('bba'))).toEqual([true, true, false])
    expect(evaluatePast(LTL.implies(a, LTL.once(b)), trace('abaa'))).toEqual([false, true, true, true])
  })

  it('refuses a formula the recurrence cannot fold alone', () => {
    expect(() => evaluatePast(LTL.eventually(a, { within: 2 }), trace('ab'))).toThrow(
      /past-definite/,
    )
  })
})

describe('safety properties latch on the first violation', () => {
  const noA = LTL.always(LTL.not(a))

  it('reports satisfied until the offending event, then stays violated', () => {
    expect(statuses(noA, 'bbabb')).toEqual([
      'satisfied',
      'satisfied',
      'violated',
      'violated',
      'violated',
    ])
  })

  it('names the offending event and the failing subterm', () => {
    const sec01 = LTL.always(LTL.implies(a, LTL.once(b)))
    const { verdicts } = run(sec01, 'baa')
    const failing = run(sec01, 'aab').verdicts[0]
    expect(failing?.status).toBe('violated')
    expect(failing?.cause?.event.seq).toBe(0)
    expect(failing?.cause?.subformula).toBe('O toolCall(b)')
    expect(verdicts.every((verdict) => verdict.status === 'satisfied')).toBe(true)
  })
})

describe('bounded-future obligations', () => {
  const respond = LTL.always(LTL.implies(a, LTL.eventually(b, { within: 3 })))

  it('opens on the trigger and closes when the response lands inside the window', () => {
    expect(statuses(respond, 'acccb')).toEqual([
      'pending:violate',
      'pending:violate',
      'pending:violate',
      'violated',
      'violated',
    ])
    expect(statuses(respond, 'acb')).toEqual(['pending:violate', 'pending:violate', 'satisfied'])
  })

  it('counts the opening event itself as inside the window', () => {
    const bothAtOnce = LTL.always(LTL.implies(a, LTL.eventually(a, { within: 3 })))
    expect(statuses(bothAtOnce, 'aa')).toEqual(['satisfied', 'satisfied'])
  })

  it('expires exactly k events after opening', () => {
    expect(statuses(respond, 'accc')).toEqual([
      'pending:violate',
      'pending:violate',
      'pending:violate',
      'violated',
    ])
    expect(statuses(respond, 'acccb').at(-2)).toBe('violated')
    expect(statuses(LTL.always(LTL.implies(a, LTL.eventually(b, { within: 1 }))), 'ab')).toEqual([
      'pending:violate',
      'satisfied',
    ])
  })

  it('blames the bounded subterm and the event that opened the obligation', () => {
    const { verdicts } = run(respond, 'cacccc')
    const failure = verdicts.find((verdict) => verdict.status === 'violated')
    expect(failure?.cause?.event.seq).toBe(1)
    expect(failure?.cause?.subformula).toBe('F<=3 toolCall(b)')
  })

  it('resolves next at exactly the following event', () => {
    const nextB = LTL.always(LTL.implies(a, LTL.next(b)))
    expect(statuses(nextB, 'cab')).toEqual(['satisfied', 'pending:violate', 'satisfied'])
    expect(statuses(nextB, 'cac')).toEqual(['satisfied', 'pending:violate', 'violated'])
  })

  it('leans satisfy when the pending obligation would be met by the run ending', () => {
    const neverBSoon = LTL.always(LTL.implies(a, LTL.not(LTL.eventually(b, { within: 2 }))))
    expect(statuses(neverBSoon, 'accc')).toEqual([
      'pending:satisfy',
      'pending:satisfy',
      'satisfied',
      'satisfied',
    ])
    expect(statuses(neverBSoon, 'acb')).toEqual(['pending:satisfy', 'pending:satisfy', 'violated'])
  })

  it('tracks several overlapping obligations independently', () => {
    expect(statuses(respond, 'aaab')).toEqual([
      'pending:violate',
      'pending:violate',
      'pending:violate',
      'satisfied',
    ])
    expect(statuses(respond, 'aaacc')).toEqual([
      'pending:violate',
      'pending:violate',
      'pending:violate',
      'violated',
      'violated',
    ])
  })
})

describe('end-of-run resolution', () => {
  const respond = LTL.always(LTL.implies(a, LTL.eventually(b, { within: 5 })))

  it('turns an open obligation into a violation on a completed run', () => {
    const { program, state } = run(respond, 'ac')
    const verdict = resolveAutomaton(program, state, 'completed')
    expect(verdict.status).toBe('violated')
    expect(verdict.cause?.event.seq).toBe(0)
    expect(verdict.cause?.subformula).toBe('F<=5 toolCall(b)')
  })

  it('leaves it unresolved on a canceled or errored run', () => {
    const { program, state } = run(respond, 'ac')
    expect(resolveAutomaton(program, state, 'canceled').status).toBe('unresolved')
    expect(resolveAutomaton(program, state, 'errored').status).toBe('unresolved')
  })

  it('keeps a satisfied or violated property at its terminal status', () => {
    const clean = run(respond, 'ab')
    expect(resolveAutomaton(clean.program, clean.state, 'completed').status).toBe('satisfied')
    expect(resolveAutomaton(clean.program, clean.state, 'canceled').status).toBe('satisfied')

    const broken = run(LTL.always(LTL.not(a)), 'a')
    expect(resolveAutomaton(broken.program, broken.state, 'canceled').status).toBe('violated')
  })

  it('resolves an obligation that only the run ending can satisfy', () => {
    const neverBSoon = LTL.always(LTL.implies(a, LTL.not(LTL.eventually(b, { within: 9 }))))
    const { program, state } = run(neverBSoon, 'ac')
    expect(resolveAutomaton(program, state, 'completed').status).toBe('satisfied')
  })
})

describe('state size bound', () => {
  it('keeps slots at the subformula count and obligations at exactly k over a long run', () => {
    const within = 50
    const formula = LTL.always(LTL.eventually(b, { within }))
    const program = compileFormula(formula)

    let state = initialState(program)
    let maxObligations = 0
    const slots = new Set<number>()

    for (let seq = 0; seq < 5_000; seq += 1) {
      const name = seq % (within + 1) === within ? 'b' : 'c'
      const event: TraceEvent = { runId: 'run-1', seq, ts: seq, kind: 'tool.call', name }
      state = stepAutomaton(program, state, event).state
      const inspected = inspectAutomaton(state)
      slots.add(inspected.slots)
      maxObligations = Math.max(maxObligations, inspected.obligations)
    }

    expect(state.violated).toBe(false)
    expect([...slots]).toEqual([program.nodes.length])
    expect(program.nodes.length).toBe(2)
    // Exactly k, not k+1: the obligation opened at the current tick is the one discharged by the deadline event.
    expect(maxObligations).toBe(within)
  })

  it('holds the same bound at every window, right up to the event that breaks the rule', () => {
    for (const within of [1, 2, 3, 17]) {
      const program = compileFormula(LTL.always(LTL.eventually(b, { within })))
      let state = initialState(program)
      let maxObligations = 0

      for (let seq = 0; seq < 200; seq += 1) {
        const event: TraceEvent = { runId: 'run-1', seq, ts: seq, kind: 'tool.call', name: 'c' }
        state = stepAutomaton(program, state, event).state
        maxObligations = Math.max(maxObligations, inspectAutomaton(state).obligations)
      }

      expect(state.violated).toBe(true)
      expect(maxObligations).toBe(within)
    }
  })

  it('says how much state a bound costs without overstating it', () => {
    const warning = validateFormula(LTL.always(LTL.eventually(b, { within: EXTREME_BOUND_THRESHOLD + 1 }))).warnings[0]
    expect(warning?.code).toBe('extreme-bound')
    expect(warning?.message).toContain(`keeps up to ${EXTREME_BOUND_THRESHOLD + 1} obligations`)
  })

  it('drops every obligation once the property is violated', () => {
    const program = compileFormula(LTL.always(LTL.implies(a, LTL.eventually(b, { within: 2 }))))
    let state = initialState(program)
    for (const event of trace('aaaccccccc')) {
      state = stepAutomaton(program, state, event).state
    }
    expect(state.violated).toBe(true)
    expect(inspectAutomaton(state).obligations).toBe(0)
  })
})

describe('program compilation', () => {
  it('peels leading always layers and keeps the printed form of the whole rule', () => {
    const formula = LTL.always(LTL.always(LTL.implies(a, LTL.once(b))))
    const program = compileFormula(formula)
    expect(program.text).toBe('G(G(toolCall(a) -> O toolCall(b)))')
    expect(program.nodes).toHaveLength(4)
    expect(describeFormula(formula.operand)).toBe('G(toolCall(a) -> O toolCall(b))')
  })

  it('renders the reference shape verbatim', () => {
    const formula = LTL.always(
      LTL.implies(P.custom('p', () => true), LTL.eventually(P.custom('q', () => true), { within: 20 })),
    )
    expect(describeFormula(formula)).toBe('G(p -> F<=20 q)')
  })
})
