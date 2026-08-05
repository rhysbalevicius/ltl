import { describe, expect, it } from 'vitest'
import { callSignature, checkTrace, Checks, createMonitor, LTL, P } from '../src/index.js'
import type { Rule, TraceEvent, VerdictEvent } from '../src/index.js'

function call(seq: number, name: string, payload?: unknown, payloadHash?: string): TraceEvent {
  const event: TraceEvent = { runId: 'run-fx', seq, ts: seq, kind: 'tool.call', name }
  if (payload !== undefined) event.payload = payload
  if (payloadHash !== undefined) event.meta = { payloadHash }
  return event
}

function result(seq: number, name: string): TraceEvent {
  return { runId: 'run-fx', seq, ts: seq, kind: 'tool.result', name }
}

function summarize(verdicts: readonly VerdictEvent[]): string[] {
  return verdicts.map((verdict) => {
    const cause = verdict.cause === undefined ? '' : ` @${verdict.cause.event.seq} ${verdict.cause.subformula}`
    return `${verdict.seq} ${verdict.rule.id} ${verdict.status}${cause}`
  })
}

describe('call signatures', () => {
  it('prefers the hash an adapter attached', () => {
    expect(callSignature(call(0, 'fetchRates', { pair: 'USD/EUR' }, 'sha256:abc'))).toBe('fetchRates#sha256:abc')
  })

  it('falls back to a canonical payload rendering that ignores key order', () => {
    expect(callSignature(call(0, 'x', { a: 1, b: [2, { c: 3 }] }))).toBe(
      callSignature(call(9, 'x', { b: [2, { c: 3 }], a: 1 })),
    )
    expect(callSignature(call(0, 'x', { a: 1 }))).not.toBe(callSignature(call(0, 'x', { a: 2 })))
    expect(callSignature(call(0, 'x'))).not.toBe(callSignature(call(0, 'y')))
  })
})

describe('loop', () => {
  const check = Checks.loop({ n: 3 })

  it('names itself from its arguments', () => {
    expect(check.id).toBe('CHECK/loop/3')
    expect(check.description).toBe('no tool call repeats identically 3 times in a row')
    expect(Checks.loop({ tool: 'fetchRates', n: 2 }).id).toBe('CHECK/loop/fetchRates/2')
  })

  it('triggers on the third identical call and reports the event that closed the loop', () => {
    const spinning = [
      call(0, 'fetchRates', { pair: 'USD/EUR' }),
      result(1, 'fetchRates'),
      call(2, 'fetchRates', { pair: 'USD/EUR' }),
      result(3, 'fetchRates'),
      call(4, 'fetchRates', { pair: 'USD/EUR' }),
    ]
    expect(summarize(checkTrace({ rules: [], checks: [check] }, spinning))).toEqual([
      '4 CHECK/loop/3 violated @4 loop(n=3)',
      '4 CHECK/loop/3 violated',
    ])
  })

  it('clears the streak when the arguments change, and again when a different tool intervenes', () => {
    const varied = [
      call(0, 'fetchRates', { pair: 'USD/EUR' }),
      call(1, 'fetchRates', { pair: 'USD/EUR' }),
      call(2, 'fetchRates', { pair: 'GBP/EUR' }),
      call(3, 'fetchRates', { pair: 'GBP/EUR' }),
    ]
    const interleaved = [
      call(0, 'fetchRates', { pair: 'USD/EUR' }),
      call(1, 'fetchRates', { pair: 'USD/EUR' }),
      call(2, 'transferFunds'),
      call(3, 'fetchRates', { pair: 'USD/EUR' }),
    ]
    expect(summarize(checkTrace({ rules: [], checks: [check] }, varied)).at(-1)).toBe(
      '3 CHECK/loop/3 satisfied',
    )
    expect(summarize(checkTrace({ rules: [], checks: [check] }, interleaved)).at(-1)).toBe(
      '3 CHECK/loop/3 satisfied',
    )
  })

  it('ignores everything but its own tool when one is named', () => {
    const narrowed = Checks.loop({ tool: 'fetchRates', n: 2 })
    const trace = [call(0, 'fetchRates'), call(1, 'transferFunds'), call(2, 'fetchRates')]
    expect(summarize(checkTrace({ rules: [], checks: [narrowed] }, trace))[0]).toBe(
      '2 CHECK/loop/fetchRates/2 violated @2 loop(fetchRates, n=2)',
    )
  })
})

describe('duplicateCall', () => {
  const check = Checks.duplicateCall({ window: 3 })

  it('triggers on a repeat inside the window and stays clean just outside it', () => {
    const inside = [call(0, 'fetchRates', { pair: 'USD/EUR' }), result(1, 'x'), call(2, 'fetchRates', { pair: 'USD/EUR' })]
    const outside = [
      call(0, 'fetchRates', { pair: 'USD/EUR' }),
      result(1, 'x'),
      result(2, 'y'),
      result(3, 'z'),
      call(4, 'fetchRates', { pair: 'USD/EUR' }),
    ]
    expect(summarize(checkTrace({ rules: [], checks: [check] }, inside))[0]).toBe(
      '2 CHECK/duplicate-call/3 violated @2 duplicateCall(window=3)',
    )
    expect(summarize(checkTrace({ rules: [], checks: [check] }, outside)).at(-1)).toBe(
      '4 CHECK/duplicate-call/3 satisfied',
    )
  })

  it('reads its window inclusively, exactly as a bounded eventually does', () => {
    const atTheBoundary = [call(0, 'x'), result(1, 'r'), result(2, 'r'), call(3, 'x')]
    const justPastIt = [call(0, 'x'), result(1, 'r'), result(2, 'r'), result(3, 'r'), call(4, 'x')]
    expect(summarize(checkTrace({ rules: [], checks: [check] }, atTheBoundary))[0]).toBe(
      '3 CHECK/duplicate-call/3 violated @3 duplicateCall(window=3)',
    )
    expect(summarize(checkTrace({ rules: [], checks: [check] }, justPastIt)).at(-1)).toBe(
      '4 CHECK/duplicate-call/3 satisfied',
    )
  })

  it('treats different arguments to the same tool as different calls', () => {
    const trace = [call(0, 'fetchRates', { pair: 'USD/EUR' }), call(1, 'fetchRates', { pair: 'GBP/EUR' })]
    expect(summarize(checkTrace({ rules: [], checks: [check] }, trace)).at(-1)).toBe(
      '1 CHECK/duplicate-call/3 satisfied',
    )
  })

  it('keeps only the window in state, however long the run', () => {
    const monitor = createMonitor({ rules: [], checks: [Checks.duplicateCall({ window: 5 })] })
    for (let seq = 0; seq < 500; seq += 1) monitor.step(call(seq, `tool-${seq}`))
    const state = monitor.state[0]?.automaton as { recent: readonly unknown[] }
    expect(state.recent.length).toBeLessThanOrEqual(6)
  })
})

describe('callBudget', () => {
  const check = Checks.callBudget({ max: 3 })

  it('allows exactly the budget and fails on the call after it', () => {
    const withinBudget = [call(0, 'a'), result(1, 'a'), call(2, 'b'), call(3, 'c')]
    expect(summarize(checkTrace({ rules: [], checks: [check] }, withinBudget)).at(-1)).toBe(
      '3 CHECK/call-budget/3 satisfied',
    )
    expect(summarize(checkTrace({ rules: [], checks: [check] }, [...withinBudget, call(4, 'd')]))[0]).toBe(
      '4 CHECK/call-budget/3 violated @4 callBudget(max=3)',
    )
  })

  it('counts only its own tool when one is named', () => {
    const narrowed = Checks.callBudget({ tool: 'transferFunds', max: 1 })
    const trace = [call(0, 'fetchRates'), call(1, 'transferFunds'), call(2, 'fetchRates'), call(3, 'transferFunds')]
    expect(summarize(checkTrace({ rules: [], checks: [narrowed] }, trace))[0]).toBe(
      '3 CHECK/call-budget/transferFunds/1 violated @3 callBudget(transferFunds, max=1)',
    )
  })
})

describe('checks are indistinguishable from rules', () => {
  const rule: Rule = {
    id: 'SAFE-01',
    description: 'dropTable never runs',
    formula: LTL.always(LTL.not(P.toolCall('dropTable'))),
  }
  const check = Checks.callBudget({ max: 1 })
  const events = [call(0, 'dropTable'), call(1, 'fetchRates')]

  it('produces verdicts of the same shape, with the same keys', () => {
    const [ruleVerdict] = checkTrace({ rules: [rule] }, events)
    const [checkVerdict] = checkTrace({ rules: [], checks: [check] }, events)
    expect(Object.keys(checkVerdict as VerdictEvent).sort()).toEqual(
      Object.keys(ruleVerdict as VerdictEvent).sort(),
    )
    expect(checkVerdict?.rule).toEqual({ id: 'CHECK/call-budget/1', description: 'at most 1 tool call in a run' })
    expect(checkVerdict?.cause?.event).toStrictEqual(events[1])
  })

  it('honours the same mode resolution', () => {
    expect([...createMonitor({ rules: [rule], checks: [check] }).modes.values()]).toEqual([
      'observe',
      'observe',
    ])
    expect([...createMonitor({ rules: [rule], checks: [check], onViolation: 'deny' }).modes.values()]).toEqual([
      'deny',
      'deny',
    ])
    expect([
      ...createMonitor({ rules: [rule], checks: [Checks.callBudget({ max: 1, mode: 'abort' })] }).modes.values(),
    ]).toEqual(['observe', 'abort'])
    expect([...createMonitor({ rules: [rule], checks: [check], enforce: true }).modes.values()]).toEqual([
      'abort',
      'abort',
    ])
  })

  it('shares one state array and one transition with the rules', () => {
    const monitor = createMonitor({ rules: [rule], checks: [check] })
    expect(monitor.state.map((property) => property.ruleId)).toEqual(['SAFE-01', 'CHECK/call-budget/1'])
    for (const event of events) monitor.step(event)
    expect(monitor.state.map((property) => property.status)).toEqual(['violated', 'violated'])
  })

  it('leaves peek side-effect free', () => {
    const monitor = createMonitor({ rules: [rule], checks: [Checks.loop({ n: 2 }), check] })
    monitor.step(call(0, 'fetchRates'))
    const before = JSON.stringify(monitor.state)
    const first = monitor.peek(call(1, 'fetchRates'))
    expect(monitor.peek(call(1, 'fetchRates'))).toStrictEqual(first)
    expect(JSON.stringify(monitor.state)).toBe(before)
    expect(monitor.step(call(1, 'fetchRates'))).toStrictEqual(first)
  })

  it('rejects a check whose id collides with a rule', () => {
    expect(() =>
      createMonitor({ rules: [rule], checks: [Checks.callBudget({ max: 1, id: 'SAFE-01' })] }),
    ).toThrow(/duplicate rule id 'SAFE-01'/)
  })

  it('resolves to its terminal status when the run ends', () => {
    const clean = checkTrace({ rules: [], checks: [check] }, [call(0, 'a')], 'completed')
    expect(summarize(clean)).toEqual(['0 CHECK/call-budget/1 satisfied'])
    const canceled = checkTrace({ rules: [], checks: [check] }, events, 'canceled')
    expect(summarize(canceled).at(-1)).toBe('1 CHECK/call-budget/1 violated')
  })
})
