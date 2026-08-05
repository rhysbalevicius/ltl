import { describe, expect, it } from 'vitest'
import { checkTrace, DEFAULT_WITHIN, describeFormula, Patterns, P } from '../src/index.js'
import type { Formula, TraceEvent, VerdictStatus } from '../src/index.js'

const drop = P.toolCall('drop')
const write = P.toolCall('write')
const approve = P.toolResult('approve')
const transfer = P.toolCall('transfer')
const done = P.toolResult('transfer')

function trace(script: string): TraceEvent[] {
  const named: Record<string, TraceEvent['kind']> = { d: 'tool.call', w: 'tool.call', t: 'tool.call' }
  return [...script].map((token, seq) => {
    const kind = named[token] ?? 'tool.result'
    const name = { d: 'drop', w: 'write', t: 'transfer', a: 'approve', r: 'transfer' }[token] ?? token
    return { runId: 'run-1', seq, ts: seq, kind, name }
  })
}

/**
 * Terminal status of the single rule under test, which is what a satisfying or violating trace is asserting.
 *
 * A missing verdict is a failure, not a pass: defaulting it to `satisfied` would make a pattern that reports nothing at all
 * indistinguishable from one that holds.
 */
function outcome(formula: Formula, script: string): VerdictStatus {
  const verdicts = checkTrace({ rules: [{ id: 'UNDER-TEST', description: 'pattern under test', formula }] }, trace(script))
  const last = verdicts[verdicts.length - 1]
  if (last === undefined) throw new Error(`no verdict for ${describeFormula(formula)} over ${JSON.stringify(script)}`)
  return last.status
}

describe('absence', () => {
  const globally = Patterns.absence(drop)

  it('reads as G(!p)', () => {
    expect(describeFormula(globally)).toBe('G(!toolCall(drop))')
  })

  it('holds when the event never occurs and fails when it does', () => {
    expect(outcome(globally, 'wwaw')).toBe('satisfied')
    expect(outcome(globally, 'wwdw')).toBe('violated')
  })

  it('scopes to after an enabling event', () => {
    const afterWrite = Patterns.absence(drop, { scope: { after: write } })
    expect(describeFormula(afterWrite)).toBe('G(O toolCall(write) -> !toolCall(drop))')
    expect(outcome(afterWrite, 'daww')).toBe('satisfied')
    expect(outcome(afterWrite, 'awdw')).toBe('violated')
  })

  it('scopes to the prefix before an event', () => {
    const beforeApprove = Patterns.absence(drop, { scope: { before: approve } })
    expect(describeFormula(beforeApprove)).toBe('G(!(O toolResult(approve)) -> !toolCall(drop))')
    expect(outcome(beforeApprove, 'wadw')).toBe('satisfied')
    expect(outcome(beforeApprove, 'wdaw')).toBe('violated')
  })

  it('scopes to an open window that reopens each time the enabling event repeats', () => {
    const between = Patterns.absence(drop, { scope: { after: write, until: approve } })
    expect(describeFormula(between)).toBe(
      'G((!toolResult(approve) S toolCall(write)) -> !toolCall(drop))',
    )
    expect(outcome(between, 'wadw')).toBe('satisfied')
    expect(outcome(between, 'wdaw')).toBe('violated')
    expect(outcome(between, 'wawd')).toBe('violated')
  })
})

describe('precedence', () => {
  const rule = Patterns.precedence(approve, transfer)

  it('reads as G(q -> O p)', () => {
    expect(describeFormula(rule)).toBe('G(toolCall(transfer) -> O toolResult(approve))')
  })

  it('holds when the enabler came first and fails when it did not', () => {
    expect(outcome(rule, 'awt')).toBe('satisfied')
    expect(outcome(rule, 'wta')).toBe('violated')
  })

  it('holds vacuously when the guarded event never occurs at all', () => {
    expect(outcome(rule, 'aww')).toBe('satisfied')
    expect(outcome(rule, 'www')).toBe('satisfied')
  })

  it('is not satisfied merely because the enabler appears somewhere', () => {
    // The enabler has to precede: after the fact does not count, and the second transfer inherits the first one's failure.
    expect(outcome(rule, 'taw')).toBe('violated')
    expect(outcome(rule, 'tat')).toBe('violated')
    expect(outcome(rule, 'atat')).toBe('satisfied')
  })

  it('accepts an enabler at the same position as the first guarded event', () => {
    expect(outcome(rule, 'at')).toBe('satisfied')
  })
})

describe('response', () => {
  const rule = Patterns.response(transfer, done, { within: 2 })

  it('reads as G(p -> F<=k q) and defaults the window', () => {
    expect(describeFormula(rule)).toBe('G(toolCall(transfer) -> F<=2 toolResult(transfer))')
    expect(describeFormula(Patterns.response(transfer, done))).toBe(
      `G(toolCall(transfer) -> F<=${DEFAULT_WITHIN} toolResult(transfer))`,
    )
    expect(DEFAULT_WITHIN).toBe(20)
  })

  it('holds when the response lands inside the window and fails when it is late', () => {
    expect(outcome(rule, 'twr')).toBe('satisfied')
    expect(outcome(rule, 'twwr')).toBe('violated')
  })

  it('fails a completed run that never answered at all', () => {
    expect(outcome(rule, 'tw')).toBe('violated')
  })
})
