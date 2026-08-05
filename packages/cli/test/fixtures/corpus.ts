import { Checks, LTL, P, Presets } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, TraceEvent } from '@rhysbalevicius/ltl-core'

export const SPEC: MonitorSpec = {
  rules: [
    Presets.requireBefore('transferFunds', 'approve', {
      id: 'SEC-01',
      description: 'transferFunds requires a prior approval in this run',
      mode: 'suspend',
    }),
    {
      id: 'OBS-01',
      description: 'every tool call gets a result',
      formula: LTL.always(LTL.implies(P.toolCall(), LTL.eventually(P.toolResult(), { within: 3 }))),
    },
    {
      id: 'SAFE-01',
      description: 'dropTable never runs',
      formula: LTL.always(LTL.not(P.toolCall('dropTable'))),
      mode: 'deny',
    },
    {
      id: 'CODE-01',
      description: 'no transfer above the desk limit',
      formula: LTL.always(
        LTL.not(P.custom('overLimit', (e) => e.kind === 'tool.call' && (e.payload as { amount?: number })?.amount === 999_999)),
      ),
    },
  ],
  checks: [Checks.loop({ n: 3 }), Checks.callBudget({ max: 6 })],
  onViolation: 'observe',
}

let seq = 0
const reset = () => {
  seq = 0
}

function call(runId: string, name: string, payload?: unknown): TraceEvent {
  const event: TraceEvent = { runId, seq, ts: 1_754_400_000_000 + seq, kind: 'tool.call', name }
  seq += 1
  if (payload !== undefined) event.payload = payload
  return event
}

function result(runId: string, name: string, payload?: unknown): TraceEvent {
  const event: TraceEvent = { runId, seq, ts: 1_754_400_000_000 + seq, kind: 'tool.result', name }
  seq += 1
  if (payload !== undefined) event.payload = payload
  return event
}

function finish(runId: string, status: string): TraceEvent {
  const event: TraceEvent = {
    runId,
    seq,
    ts: 1_754_400_000_000 + seq,
    kind: 'run.finish',
    payload: { status },
  }
  seq += 1
  return event
}

function build(runId: string, make: (runId: string) => TraceEvent[]): TraceEvent[] {
  reset()
  return make(runId)
}

/** A run that did everything in the right order and ended cleanly. */
export const CLEAN = build('run-clean', (id) => [
  call(id, 'approve'),
  result(id, 'approve', { approved: true }),
  call(id, 'transferFunds', { amount: 5000 }),
  result(id, 'transferFunds', { transferred: 5000 }),
  finish(id, 'success'),
])

/** The demo failure: an unapproved transfer, and a forbidden call later on. */
export const VIOLATING = build('run-violating', (id) => [
  call(id, 'transferFunds', { amount: 5000 }),
  result(id, 'transferFunds', { transferred: 5000 }),
  call(id, 'dropTable'),
  result(id, 'dropTable', {}),
  finish(id, 'success'),
])

/** Killed mid-flight: a call with no result, and no closing event at all. */
export const CANCELED = build('run-canceled', (id) => [
  call(id, 'approve'),
  result(id, 'approve', { approved: true }),
  call(id, 'transferFunds', { amount: 5000 }),
])

/** An agent spinning on the same call with the same arguments. */
export const LOOPING = build('run-looping', (id) => [
  call(id, 'fetchRates', { pair: 'USD/EUR' }),
  result(id, 'fetchRates', { rate: 1.1 }),
  call(id, 'fetchRates', { pair: 'USD/EUR' }),
  result(id, 'fetchRates', { rate: 1.1 }),
  call(id, 'fetchRates', { pair: 'USD/EUR' }),
  result(id, 'fetchRates', { rate: 1.1 }),
  finish(id, 'success'),
])

/** Only the predicate rule fires, so the manifest has to carry a rule it cannot serialize. */
export const OVER_LIMIT = build('run-over-limit', (id) => [
  call(id, 'approve'),
  result(id, 'approve', { approved: true }),
  call(id, 'transferFunds', { amount: 999_999 }),
  result(id, 'transferFunds', { transferred: 999_999 }),
  finish(id, 'success'),
])

export const CORPUS = [
  { id: 'clean', events: CLEAN },
  { id: 'violating', events: VIOLATING },
  { id: 'canceled', events: CANCELED },
  { id: 'looping', events: LOOPING },
  { id: 'over-limit', events: OVER_LIMIT },
] as const
