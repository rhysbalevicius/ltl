import { describe, expect, it } from 'vitest'
import { checkTrace, createMonitor, describeFormula, LTL, P, Presets } from '../src/index.js'
import type { TraceEvent, VerdictEvent } from '../src/index.js'

function call(seq: number, name: string): TraceEvent {
  return { runId: 'run-fx', seq, ts: seq, kind: 'tool.call', name }
}

function result(seq: number, name: string): TraceEvent {
  return { runId: 'run-fx', seq, ts: seq, kind: 'tool.result', name }
}

function lifecycle(seq: number, kind: 'run.suspend' | 'run.resume'): TraceEvent {
  return { runId: 'run-fx', seq, ts: seq, kind }
}

function summarize(verdicts: readonly VerdictEvent[]): string[] {
  return verdicts.map((verdict) => `${verdict.seq} ${verdict.rule.id} ${verdict.status}`)
}

describe('requireBefore, wired end to end', () => {
  const sec01 = Presets.requireBefore('transferFunds', 'approve')

  it('produces the same formula a hand-written combinator rule would', () => {
    const handWritten = LTL.always(
      LTL.implies(P.toolCall('transferFunds'), LTL.once(P.toolResult('approve'))),
    )
    expect(describeFormula(sec01.formula)).toBe(describeFormula(handWritten))
    expect(describeFormula(sec01.formula)).toBe(
      'G(toolCall(transferFunds) -> O toolResult(approve))',
    )
  })

  it('carries a generated id, a human description, and no enforcement of its own', () => {
    expect(sec01.id).toBe('PRESET/require-before/transferFunds')
    expect(sec01.description).toBe('transferFunds requires a prior approve in this run')
    expect(sec01.mode).toBeUndefined()
  })

  it('accepts overrides for id, description, and mode', () => {
    const overridden = Presets.requireBefore('transferFunds', 'approve', {
      id: 'SEC-01',
      description: 'transferFunds requires a prior approval in this run',
      mode: 'suspend',
    })
    expect(overridden.id).toBe('SEC-01')
    expect(overridden.description).toBe('transferFunds requires a prior approval in this run')
    expect(overridden.mode).toBe('suspend')
    expect(describeFormula(overridden.formula)).toBe(describeFormula(sec01.formula))
  })

  it('drops straight into a monitor and rules on real traces', () => {
    const misbehaving = [call(0, 'transferFunds'), result(1, 'transferFunds')]
    const wellBehaved = [call(0, 'approve'), result(1, 'approve'), call(2, 'transferFunds')]

    expect(summarize(checkTrace({ rules: [sec01] }, misbehaving))).toEqual([
      '0 PRESET/require-before/transferFunds violated',
      '1 PRESET/require-before/transferFunds violated',
    ])
    expect(summarize(checkTrace({ rules: [sec01] }, wellBehaved))).toEqual([
      '2 PRESET/require-before/transferFunds satisfied',
    ])
  })

  it('reports the offending call and the unmet prerequisite', () => {
    const monitor = createMonitor({ rules: [sec01] })
    const [verdict] = monitor.step(call(0, 'transferFunds'))
    expect(verdict?.cause?.event.name).toBe('transferFunds')
    expect(verdict?.cause?.subformula).toBe('O toolResult(approve)')
  })

  it('takes a proposition instead of a tool name when the default kind is wrong', () => {
    const onLargeTransfers = Presets.requireBefore(
      P.toolCall('transferFunds', { amount: P.gt(1000) }),
      'approve',
    )
    expect(onLargeTransfers.id).toBe('PRESET/require-before/toolCall-transferFunds-amount-1000')
    expect(checkTrace({ rules: [onLargeTransfers] }, [call(0, 'transferFunds')]).at(-1)?.status).toBe(
      'satisfied',
    )
    const large: TraceEvent = { ...call(0, 'transferFunds'), payload: { amount: 5000 } }
    expect(checkTrace({ rules: [onLargeTransfers] }, [large]).at(-1)?.status).toBe('violated')
  })
})

describe('requireHumanBefore', () => {
  const rule = Presets.requireHumanBefore('transferFunds')

  it('expands to a precedence over the resume event', () => {
    expect(rule.id).toBe('PRESET/require-human-before/transferFunds')
    expect(describeFormula(rule.formula)).toBe('G(toolCall(transferFunds) -> O runResume)')
  })

  it('holds only when a suspend and resume completed first', () => {
    const approved = [
      lifecycle(0, 'run.suspend'),
      lifecycle(1, 'run.resume'),
      call(2, 'transferFunds'),
    ]
    const unapproved = [lifecycle(0, 'run.suspend'), call(1, 'transferFunds')]
    expect(checkTrace({ rules: [rule] }, approved).at(-1)?.status).toBe('satisfied')
    expect(checkTrace({ rules: [rule] }, unapproved).at(-1)?.status).toBe('violated')
  })
})

describe('neverAfter', () => {
  const rule = Presets.neverAfter('write_db', 'drop_table')

  it('expands to a scoped absence', () => {
    expect(rule.id).toBe('PRESET/never-after/write_db-drop_table')
    expect(rule.description).toBe('drop_table never runs once write_db has run')
    expect(describeFormula(rule.formula)).toBe('G(O toolCall(write_db) -> !toolCall(drop_table))')
  })

  it('allows the forbidden call before the trigger and blocks it after', () => {
    const before = [call(0, 'drop_table'), call(1, 'write_db')]
    const after = [call(0, 'write_db'), call(1, 'drop_table')]
    expect(checkTrace({ rules: [rule] }, before).at(-1)?.status).toBe('satisfied')
    expect(checkTrace({ rules: [rule] }, after).at(-1)?.status).toBe('violated')
  })
})

describe('respondWithin', () => {
  const rule = Presets.respondWithin(P.toolCall(), P.toolResult())

  it('names a tool the way every other preset does', () => {
    // The body always resolved a string; only the parameter type disagreed, which made the documented form uncompilable.
    const byName = Presets.respondWithin('fetch', 'fetch', { within: 3 })
    expect(describeFormula(byName.formula)).toBe('G(toolCall(fetch) -> F<=3 toolResult(fetch))')
    expect(byName.id).toBe('PRESET/respond-within/fetch-fetch')
  })

  it('defaults its window to twenty events', () => {
    expect(rule.id).toBe('PRESET/respond-within/toolCall-toolResult')
    expect(rule.description).toBe('every toolCall is answered by toolResult within 20 events')
    expect(describeFormula(rule.formula)).toBe('G(toolCall -> F<=20 toolResult)')
  })

  it('honours a narrower window', () => {
    const tight = Presets.respondWithin(P.toolCall(), P.toolResult(), { within: 1 })
    expect(describeFormula(tight.formula)).toBe('G(toolCall -> F<=1 toolResult)')
    expect(checkTrace({ rules: [tight] }, [call(0, 'a'), result(1, 'a')]).at(-1)?.status).toBe(
      'satisfied',
    )
    expect(checkTrace({ rules: [tight] }, [call(0, 'a'), call(1, 'b')]).at(-1)?.status).toBe(
      'violated',
    )
  })
})

describe('the pack as a whole', () => {
  it('generates unique ids and coexists in one monitor', () => {
    const rules = [
      Presets.requireBefore('transferFunds', 'approve'),
      Presets.requireHumanBefore('transferFunds'),
      Presets.neverAfter('write_db', 'drop_table'),
      Presets.respondWithin(P.toolCall(), P.toolResult()),
    ]
    expect(new Set(rules.map((rule) => rule.id)).size).toBe(4)
    expect(() => createMonitor({ rules })).not.toThrow()
    expect(rules.every((rule) => rule.mode === undefined)).toBe(true)
  })
})
