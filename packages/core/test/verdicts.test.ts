import { describe, expect, it } from 'vitest'
import { checkTrace, createMonitor, LTL, P } from '../src/index.js'
import type { MonitorSpec, Rule, TraceEvent, VerdictEvent } from '../src/index.js'

const SEC_01: Rule = {
  id: 'SEC-01',
  description: 'transferFunds requires a prior approval in this run',
  formula: LTL.always(LTL.implies(P.toolCall('transferFunds'), LTL.once(P.toolResult('approve')))),
}

const OBS_01: Rule = {
  id: 'OBS-01',
  description: 'every tool call gets a result',
  formula: LTL.always(LTL.implies(P.toolCall(), LTL.eventually(P.toolResult(), { within: 3 }))),
}

const SAFE_01: Rule = {
  id: 'SAFE-01',
  description: 'dropTable never runs',
  formula: LTL.always(LTL.not(P.toolCall('dropTable'))),
}

const SPEC: MonitorSpec = { rules: [SEC_01, OBS_01, SAFE_01], onViolation: 'observe' }

function call(seq: number, name: string): TraceEvent {
  return { runId: 'run-fx', seq, ts: 1_754_400_000_000 + seq, kind: 'tool.call', name }
}

function result(seq: number, name: string): TraceEvent {
  return { runId: 'run-fx', seq, ts: 1_754_400_000_000 + seq, kind: 'tool.result', name }
}

/** Compact rendering of a verdict stream, so an expectation reads as the sequence a reviewer would describe out loud. */
function summarize(verdicts: readonly VerdictEvent[]): string[] {
  return verdicts.map((verdict) => {
    const leaning = verdict.leaning === undefined ? '' : `:${verdict.leaning}`
    const cause = verdict.cause === undefined ? '' : ` @${verdict.cause.event.seq} ${verdict.cause.subformula}`
    return `${verdict.seq} ${verdict.rule.id} ${verdict.status}${leaning}${cause}`
  })
}

const MISBEHAVING: readonly TraceEvent[] = [
  call(0, 'transferFunds'),
  result(1, 'transferFunds'),
  call(2, 'dropTable'),
  result(3, 'dropTable'),
]

const WELL_BEHAVED: readonly TraceEvent[] = [
  call(0, 'approve'),
  result(1, 'approve'),
  call(2, 'transferFunds'),
  result(3, 'transferFunds'),
]

describe('verdict emission in observe mode', () => {
  it('yields the expected sequence over the misbehaving trace', () => {
    expect(summarize(checkTrace(SPEC, MISBEHAVING))).toEqual([
      '0 SEC-01 violated @0 O toolResult(approve)',
      '0 OBS-01 pending:violate',
      '1 OBS-01 satisfied',
      '2 OBS-01 pending:violate',
      '2 SAFE-01 violated @2 !toolCall(dropTable)',
      '3 OBS-01 satisfied',
      '3 SEC-01 violated',
      '3 OBS-01 satisfied',
      '3 SAFE-01 violated',
    ])
  })

  it('yields the expected sequence over the well-behaved trace', () => {
    expect(summarize(checkTrace(SPEC, WELL_BEHAVED))).toEqual([
      '0 OBS-01 pending:violate',
      '1 OBS-01 satisfied',
      '2 OBS-01 pending:violate',
      '3 OBS-01 satisfied',
      '3 SEC-01 satisfied',
      '3 OBS-01 satisfied',
      '3 SAFE-01 satisfied',
    ])
  })

  it('emits nothing while a property holds its status', () => {
    const quiet = createMonitor({ rules: [SAFE_01] })
    for (const event of WELL_BEHAVED) expect(quiet.step(event)).toEqual([])
    expect(quiet.finish()).toHaveLength(1)
  })

  it('emits once, not repeatedly, while a property stays violated', () => {
    const monitor = createMonitor({ rules: [SEC_01] })
    expect(monitor.step(call(0, 'transferFunds'))).toHaveLength(1)
    for (const seq of [1, 2, 3]) expect(monitor.step(call(seq, 'transferFunds'))).toEqual([])
  })

  it('emits when only the leaning changes', () => {
    const tilting: Rule = {
      id: 'TILT-01',
      description: 'after a, b must stay away briefly and c must arrive',
      formula: LTL.always(
        LTL.implies(
          P.toolCall('a'),
          LTL.and(
            LTL.not(LTL.eventually(P.toolCall('b'), { within: 2 })),
            LTL.eventually(P.toolCall('c'), { within: 5 }),
          ),
        ),
      ),
    }
    expect(summarize(checkTrace({ rules: [tilting] }, [call(0, 'a'), call(1, 'c'), call(2, 'd')]))).toEqual([
      '0 TILT-01 pending:violate',
      '1 TILT-01 pending:satisfy',
      '2 TILT-01 satisfied',
      '2 TILT-01 satisfied',
    ])
  })
})

describe('verdicts are telemetry, independent of enforcement policy', () => {
  it('carries the resolved mode without changing what is emitted', () => {
    const observed = checkTrace(SPEC, MISBEHAVING)
    const enforced = checkTrace({ ...SPEC, onViolation: 'deny' }, MISBEHAVING)
    const perRule = checkTrace({ rules: [{ ...SEC_01, mode: 'suspend' }, OBS_01, SAFE_01] }, MISBEHAVING)

    expect(summarize(enforced)).toEqual(summarize(observed))
    expect(summarize(perRule)).toEqual(summarize(observed))

    expect(new Set(observed.map((verdict) => verdict.mode))).toEqual(new Set(['observe']))
    expect(new Set(enforced.map((verdict) => verdict.mode))).toEqual(new Set(['deny']))
    expect(new Set(perRule.filter((v) => v.rule.id === 'SEC-01').map((v) => v.mode))).toEqual(
      new Set(['suspend']),
    )
  })

  it('matches the published verdict shape exactly', () => {
    const [first] = checkTrace({ rules: [SEC_01] }, MISBEHAVING)
    expect(Object.keys(first as VerdictEvent).sort()).toEqual([
      'cause',
      'mode',
      'rule',
      'runId',
      'seq',
      'status',
    ])
    expect(first).toMatchObject({
      runId: 'run-fx',
      seq: 0,
      rule: { id: 'SEC-01', description: SEC_01.description },
      status: 'violated',
      mode: 'observe',
    })
    expect(first?.cause?.event).toStrictEqual(MISBEHAVING[0])
  })
})

describe('end-of-run resolution reaches the verdict stream', () => {
  it('emits one terminal verdict per rule', () => {
    const terminal = checkTrace(SPEC, WELL_BEHAVED).filter((verdict) => verdict.seq === 3).slice(-3)
    expect(terminal.map((verdict) => `${verdict.rule.id} ${verdict.status}`)).toEqual([
      'SEC-01 satisfied',
      'OBS-01 satisfied',
      'SAFE-01 satisfied',
    ])
  })

  it('turns an obligation left open by a completed run into a violation', () => {
    const cut = [call(0, 'transferFunds'), call(1, 'approve')]
    expect(summarize(checkTrace({ rules: [OBS_01] }, cut, 'completed'))).toEqual([
      '0 OBS-01 pending:violate',
      '1 OBS-01 violated @0 F<=3 toolResult',
    ])
  })

  it('leaves the same obligation unresolved when the run was canceled', () => {
    const cut = [call(0, 'transferFunds'), call(1, 'approve')]
    expect(summarize(checkTrace({ rules: [OBS_01] }, cut, 'canceled')).at(-1)).toBe('1 OBS-01 unresolved')
  })
})
