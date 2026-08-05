import { describe, expect, it } from 'vitest'
import {
  checkTrace,
  compileFormula,
  createMonitor,
  LTL,
  P,
  renderFormula,
  resolveAutomaton,
  initialState,
  stepAutomaton,
} from '../src/index.js'
import type { Formula, TraceEvent } from '../src/index.js'

function call(seq: number, name: string): TraceEvent {
  return { runId: 'r', seq, ts: seq, kind: 'tool.call', name }
}

function causeOf(formula: Formula, events: readonly TraceEvent[]): string | undefined {
  const verdicts = checkTrace({ rules: [{ id: 'R', description: 'r', formula }] }, events)
  return verdicts.find((verdict) => verdict.status === 'violated')?.cause?.subformula
}

describe('blame does not accuse a subterm that is pending or true', () => {
  it('names the failing conjunct, not the liveness obligation beside it', () => {
    const formula = LTL.always(
      LTL.and(LTL.eventually(P.toolResult('ack'), { within: 5 }), LTL.not(P.toolCall('dropTable'))),
    )
    expect(causeOf(formula, [call(0, 'dropTable')])).toBe('!toolCall(dropTable)')
  })

  it('is not sensitive to the order the conjuncts were written in', () => {
    const forward = LTL.always(
      LTL.and(LTL.eventually(P.toolResult('ack'), { within: 5 }), LTL.not(P.toolCall('dropTable'))),
    )
    const reversed = LTL.always(
      LTL.and(LTL.not(P.toolCall('dropTable')), LTL.eventually(P.toolResult('ack'), { within: 5 })),
    )
    expect(causeOf(forward, [call(0, 'dropTable')])).toBe(causeOf(reversed, [call(0, 'dropTable')]))
  })

  it('never blames a subterm the offending event itself satisfies', () => {
    const formula = LTL.always(
      LTL.and(LTL.eventually(P.toolCall('q'), { within: 2 }), P.toolCall('a')),
    )
    expect(causeOf(formula, [call(0, 'q')])).toBe('toolCall(a)')
  })
})

describe('an expired obligation names the leaf that actually expired', () => {
  const formula = LTL.always(
    LTL.implies(
      P.toolCall('p'),
      LTL.and(LTL.eventually(P.toolCall('q'), { within: 2 }), LTL.eventually(P.toolCall('r'), { within: 2 })),
    ),
  )

  it('skips the leaf that was already discharged', () => {
    expect(causeOf(formula, [call(0, 'p'), call(1, 'q'), call(2, 'x')])).toBe('F<=2 toolCall(r)')
  })

  it('does the same when a next has already been met', () => {
    const withNext = LTL.always(
      LTL.implies(
        P.toolCall('p'),
        LTL.and(LTL.next(P.toolCall('q')), LTL.eventually(P.toolCall('r'), { within: 2 })),
      ),
    )
    expect(causeOf(withNext, [call(0, 'p'), call(1, 'q'), call(2, 'z')])).toBe('F<=2 toolCall(r)')
  })

  it('names an open leaf, not a met one, when a completed run resolves the rest', () => {
    const wide = LTL.always(
      LTL.implies(
        P.toolCall('p'),
        LTL.and(LTL.eventually(P.toolCall('q'), { within: 5 }), LTL.eventually(P.toolCall('r'), { within: 5 })),
      ),
    )
    const verdicts = checkTrace({ rules: [{ id: 'R', description: 'r', formula: wide }] }, [
      call(0, 'p'),
      call(1, 'q'),
    ])
    expect(verdicts.at(-1)?.cause?.subformula).toBe('F<=5 toolCall(r)')
  })

  it('keeps the countdown deadline in step with the leaves still open', () => {
    const uneven = LTL.always(
      LTL.implies(
        P.toolCall('p'),
        LTL.and(LTL.eventually(P.toolCall('q'), { within: 9 }), LTL.eventually(P.toolCall('r'), { within: 2 })),
      ),
    )
    const program = compileFormula(uneven)
    let state = initialState(program)
    for (const event of [call(0, 'p'), call(1, 'q')]) state = stepAutomaton(program, state, event).state

    const open = state.obligations[0] as { expiresAtTick: number }
    expect(open.expiresAtTick).toBe(2)
    expect(resolveAutomaton(program, state, 'completed').cause?.subformula).toBe('F<=2 toolCall(r)')
  })
})

describe('a blamed subformula is always findable in the printed rule', () => {
  const cases: readonly Formula[] = [
    LTL.always(LTL.and(LTL.or(P.toolCall('a'), P.toolResult('b')), P.toolCall('c'))),
    LTL.always(LTL.and(LTL.since(P.toolCall('a'), P.toolResult('b')), P.toolCall('c'))),
    LTL.always(LTL.and(LTL.implies(P.toolCall('a'), P.toolResult('b')), P.toolCall('c'))),
    LTL.always(LTL.implies(P.toolCall('a'), LTL.once(P.toolResult('b')))),
  ]

  it.each(cases.map((formula) => [renderFormula(formula).text, formula] as const))(
    'locates the cause inside %s',
    (_text, formula) => {
      const monitor = createMonitor({ rules: [{ id: 'R', description: 'r', formula }] })
      const rendered = renderFormula(formula)

      for (const name of ['a', 'b', 'c', 'z']) {
        for (const verdict of monitor.step(call(monitor.state.length, name))) {
          if (verdict.cause === undefined) continue
          const span = rendered.spans.find((candidate) => candidate.text === verdict.cause?.subformula)
          expect(span, `${verdict.cause.subformula} is not a span of ${rendered.text}`).toBeDefined()
          expect(rendered.text.slice(span?.start, span?.end)).toBe(verdict.cause.subformula)
        }
      }
    },
  )

  it('renders the parenthesised disjunction exactly as the printer does', () => {
    const formula = LTL.always(LTL.and(LTL.or(P.toolCall('a'), P.toolResult('b')), P.toolCall('c')))
    expect(causeOf(formula, [call(0, 'c')])).toBe('(toolCall(a) | toolResult(b))')
    expect(renderFormula(formula).text).toContain('(toolCall(a) | toolResult(b))')
  })
})
