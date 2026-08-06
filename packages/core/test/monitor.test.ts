import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { Checks, createMonitor, LTL, P } from '../src/index.js'
import type { MonitorSpec, Rule, TraceEvent, TraceEventKind } from '../src/index.js'

const KINDS: readonly TraceEventKind[] = ['tool.call', 'tool.result', 'step.start', 'run.suspend']
const NAMES = ['a', 'b', 'c'] as const

const RULES: readonly Rule[] = [
  {
    id: 'SEC-01',
    description: 'a requires a prior b',
    formula: LTL.always(LTL.implies(P.toolCall('a'), LTL.once(P.toolResult('b')))),
  },
  {
    id: 'OBS-01',
    description: 'every a is answered within 3 events',
    formula: LTL.always(LTL.implies(P.toolCall('a'), LTL.eventually(P.toolResult('a'), { within: 3 }))),
  },
  {
    id: 'SAFE-01',
    description: 'c never runs',
    formula: LTL.always(LTL.not(P.toolCall('c'))),
  },
  {
    id: 'SEQ-01',
    description: 'a is immediately followed by b',
    formula: LTL.always(LTL.implies(P.stepStart('a'), LTL.next(P.stepStart('b')))),
  },
  {
    id: 'PAST-01',
    description: 'b has held ever since the first suspend',
    formula: LTL.always(LTL.implies(P.runSuspend(), LTL.since(P.toolResult('b'), P.toolCall('b')))),
  },
]

/** Checks join the property array, so the purity invariant has to hold across their counters too. */
const SPEC: MonitorSpec = {
  rules: RULES,
  checks: [Checks.loop({ n: 2 }), Checks.duplicateCall({ window: 4 }), Checks.callBudget({ max: 5 })],
}

/** The repetition checks key on the payload, so a generator that never varies it would leave their counters unexercised. */
const arbPayload = fc.option(
  fc.record({ amount: fc.constantFrom(1, 2), tag: fc.constantFrom('x', 'y') }),
  { nil: undefined },
)

const arbMeta = fc.option(fc.record({ payloadHash: fc.constantFrom('h1', 'h2') }), { nil: undefined })

const arbShape = fc.record({
  kind: fc.constantFrom(...KINDS),
  name: fc.constantFrom(...NAMES),
  payload: arbPayload,
  meta: arbMeta,
})

type EventShape = { kind: TraceEventKind; name: string; payload?: unknown; meta?: Record<string, unknown> }

function eventOf(shape: EventShape, seq: number): TraceEvent {
  const event: TraceEvent = { runId: 'run-1', seq, ts: seq, kind: shape.kind, name: shape.name }
  // Spread into ordinary objects: the generator hands back null-prototype records, which no adapter would ever produce.
  if (shape.payload !== undefined) event.payload = { ...(shape.payload as object) }
  if (shape.meta !== undefined) event.meta = { ...shape.meta }
  return event
}

const arbEvent = (seq: number): fc.Arbitrary<TraceEvent> =>
  arbShape.map((shape) => eventOf(shape as EventShape, seq))

const arbTrace = fc
  .array(arbShape, { maxLength: 30 })
  .map((shapes) => shapes.map((shape, seq) => eventOf(shape as EventShape, seq)))

/** Structural clone written out rather than borrowed from a host global, since core typechecks against ES2022 alone. */
function clone<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => clone(item)) as unknown as T
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, clone(item)])
    return Object.fromEntries(entries) as T
  }
  return value
}

describe('peek is side-effect free by construction', () => {
  it('changes nothing observable, however many times it is called', () => {
    fc.assert(
      fc.property(arbTrace, arbEvent(999), (events, candidate) => {
        const monitor = createMonitor(SPEC)
        for (const event of events) monitor.step(event)

        const before = clone(monitor.state)
        const event = clone(candidate)
        const first = monitor.peek(candidate)
        const second = monitor.peek(candidate)
        const third = monitor.peek(candidate)

        expect(monitor.state).toStrictEqual(before)
        // The caller still owns the candidate: a guard reuses it verbatim when the decision comes back `observe`.
        expect(candidate).toStrictEqual(event)
        expect(second).toStrictEqual(first)
        expect(third).toStrictEqual(first)
      }),
      { numRuns: 300 },
    )
  })

  it('does not write to the events it is given', () => {
    fc.assert(
      fc.property(arbTrace, arbEvent(999), (events, candidate) => {
        const monitor = createMonitor(SPEC)
        const originals = events.map((event) => clone(event))
        for (const event of events) monitor.step(event)
        monitor.peek(candidate)
        monitor.step(candidate)
        monitor.finish('completed')

        expect(events).toStrictEqual(originals)
      }),
      { numRuns: 200 },
    )
  })

  it('leaves the input state untouched when the pure transition runs', () => {
    fc.assert(
      fc.property(arbTrace, arbEvent(999), (events, candidate) => {
        const monitor = createMonitor(SPEC)
        for (const event of events) monitor.step(event)

        const input = monitor.state
        const snapshot = clone(input)
        const transition = monitor.next(input, candidate)

        expect(input).toStrictEqual(snapshot)
        expect(transition.state).not.toBe(input)
      }),
      { numRuns: 200 },
    )
  })
})

describe('step after peek equals step', () => {
  it('agrees on both the verdicts and the resulting state', () => {
    fc.assert(
      fc.property(arbTrace, arbEvent(999), (events, candidate) => {
        const peeked = createMonitor(SPEC)
        const plain = createMonitor(SPEC)
        for (const event of events) {
          peeked.step(event)
          plain.step(event)
        }

        const previewed = peeked.peek(candidate)
        const committedAfterPeek = peeked.step(candidate)
        const committed = plain.step(candidate)

        expect(previewed).toStrictEqual(committed)
        expect(committedAfterPeek).toStrictEqual(committed)
        expect(peeked.state).toStrictEqual(plain.state)
      }),
      { numRuns: 300 },
    )
  })

  it('stays equal when peeks are interleaved throughout the whole trace', () => {
    fc.assert(
      fc.property(arbTrace, arbTrace, (events, probes) => {
        const peeked = createMonitor(SPEC)
        const plain = createMonitor(SPEC)

        for (const [index, event] of events.entries()) {
          for (const probe of probes) peeked.peek({ ...probe, seq: 900 + index })
          expect(peeked.step(event)).toStrictEqual(plain.step(event))
        }

        expect(peeked.state).toStrictEqual(plain.state)
        expect(peeked.finish()).toStrictEqual(plain.finish())
      }),
      { numRuns: 100 },
    )
  })

  it('is deterministic: the same trace always lands on the same state', () => {
    fc.assert(
      fc.property(arbTrace, (events) => {
        const first = createMonitor(SPEC)
        const second = createMonitor(SPEC)
        for (const event of events) first.step(event)
        for (const event of events) second.step(event)
        expect(first.state).toStrictEqual(second.state)
      }),
      { numRuns: 100 },
    )
  })
})

describe('monitor construction', () => {
  it('starts every property satisfied and exposes the initial state separately', () => {
    const monitor = createMonitor(SPEC)
    expect(monitor.state).toStrictEqual(monitor.initialState)
    expect(monitor.state.map((property) => property.status)).toEqual(
      [...RULES, ...(SPEC.checks ?? [])].map(() => 'satisfied'),
    )
    expect(monitor.state.map((property) => property.ruleId)).toEqual([
      ...RULES.map((rule) => rule.id),
      ...(SPEC.checks ?? []).map((check) => check.id),
    ])
  })

  it('keeps the opening state available after the run has moved on', () => {
    // `initialState` is what a scrubbing timeline replays from, so committing must not carry it along.
    const monitor = createMonitor(SPEC)
    const opening = clone(monitor.initialState)

    monitor.step({ runId: 'run-1', seq: 0, ts: 0, kind: 'tool.call', name: 'c' })

    expect(monitor.initialState).toStrictEqual(opening)
    expect(monitor.state).not.toStrictEqual(monitor.initialState)
    expect(monitor.state.find((property) => property.ruleId === 'SAFE-01')?.status).toBe('violated')
  })

  it('resolves each rule mode against the global default and the enforce shorthand', () => {
    const rules: readonly Rule[] = [
      { ...(RULES[0] as Rule), mode: 'suspend' },
      RULES[2] as Rule,
    ]
    expect([...createMonitor({ rules }).modes.values()]).toEqual(['suspend', 'observe'])
    expect([...createMonitor({ rules, onViolation: 'deny' }).modes.values()]).toEqual(['suspend', 'deny'])
    expect([...createMonitor({ rules, enforce: true }).modes.values()]).toEqual(['suspend', 'abort'])
  })

  it('rejects duplicate ids, missing metadata, and malformed formulas', () => {
    expect(() => createMonitor({ rules: [RULES[0] as Rule, RULES[0] as Rule] })).toThrow(/duplicate rule id/)
    expect(() =>
      createMonitor({ rules: [{ id: '', description: 'x', formula: LTL.always(P.toolCall('a')) }] }),
    ).toThrow(/stable, non-empty id/)
    expect(() =>
      createMonitor({ rules: [{ id: 'X', description: '', formula: LTL.always(P.toolCall('a')) }] }),
    ).toThrow(/human description/)
    expect(() =>
      createMonitor({
        rules: [{ id: 'X', description: 'x', formula: { kind: 'nope' } as never }],
      }),
    ).toThrow(/unknown operator/)
  })

  it('surfaces lint warnings without blocking construction', () => {
    const monitor = createMonitor({
      rules: [
        {
          id: 'LINT-01',
          description: 'wide window',
          formula: LTL.always(LTL.eventually(P.toolResult('a'), { within: 20_000 })),
        },
      ],
    })
    expect(monitor.warnings.map((warning) => warning.code)).toEqual(['extreme-bound'])
  })

  it('finishes at most once, and not at all when nothing was committed', () => {
    const monitor = createMonitor(SPEC)
    expect(monitor.finish()).toEqual([])

    const stepped = createMonitor(SPEC)
    stepped.step({ runId: 'run-1', seq: 0, ts: 0, kind: 'tool.call', name: 'b' })
    expect(stepped.finish()).toHaveLength(RULES.length + (SPEC.checks?.length ?? 0))
    expect(stepped.finish()).toEqual([])
  })
})

describe('state is partitioned by run id', () => {
  const approval: Rule = {
    id: 'SEC-02',
    description: 'transfer requires a prior approval in this run',
    formula: LTL.always(LTL.implies(P.toolCall('transfer'), LTL.once(P.toolResult('approve')))),
  }

  const at = (runId: string, seq: number, kind: TraceEventKind, name: string): TraceEvent => ({
    runId,
    seq,
    ts: seq,
    kind,
    name,
  })

  it('does not let an approval in one run satisfy a prerequisite in another', () => {
    const monitor = createMonitor({ rules: [approval] })
    monitor.step(at('run-1', 0, 'tool.result', 'approve'))
    monitor.step(at('run-2', 0, 'tool.call', 'transfer'))

    expect(monitor.stateFor('run-2')[0]?.status).toBe('violated')
    expect(monitor.stateFor('run-1')[0]?.status).toBe('satisfied')
  })

  it('keeps interleaved obligations on their own clocks', () => {
    const rule: Rule = {
      id: 'OBS-02',
      description: 'every a is answered within 2 events of its own run',
      formula: LTL.always(LTL.implies(P.toolCall('a'), LTL.eventually(P.toolResult('a'), { within: 2 }))),
    }
    const monitor = createMonitor({ rules: [rule] })

    monitor.step(at('run-1', 0, 'tool.call', 'a'))
    // Three run-2 events pass; run-1's window must not advance with them.
    monitor.step(at('run-2', 0, 'tool.call', 'x'))
    monitor.step(at('run-2', 1, 'tool.call', 'x'))
    monitor.step(at('run-2', 2, 'tool.call', 'x'))
    monitor.step(at('run-1', 1, 'tool.result', 'a'))

    expect(monitor.stateFor('run-1')[0]?.status).toBe('satisfied')
    expect(monitor.stateFor('run-2')[0]?.status).toBe('satisfied')
  })

  it('peeks against the candidate run alone', () => {
    const monitor = createMonitor({ rules: [approval] })
    monitor.step(at('run-1', 0, 'tool.result', 'approve'))

    const verdicts = monitor.peek(at('run-2', 0, 'tool.call', 'transfer'))
    expect(verdicts[0]?.status).toBe('violated')
    expect(monitor.peek(at('run-1', 1, 'tool.call', 'transfer'))).toEqual([])
  })

  it('finishes one run by name and every run when unnamed, each at most once', () => {
    const rule: Rule = {
      id: 'OBS-03',
      description: 'every a is answered within 5 events',
      formula: LTL.always(LTL.implies(P.toolCall('a'), LTL.eventually(P.toolResult('a'), { within: 5 }))),
    }
    const monitor = createMonitor({ rules: [rule] })
    monitor.step(at('run-1', 0, 'tool.call', 'a'))
    monitor.step(at('run-2', 0, 'tool.call', 'a'))

    const first = monitor.finish('completed', 'run-1')
    expect(first).toHaveLength(1)
    expect(first[0]?.runId).toBe('run-1')
    expect(first[0]?.status).toBe('violated')
    expect(monitor.finish('completed', 'run-1')).toEqual([])
    expect(monitor.finish('completed', 'missing-run')).toEqual([])

    const rest = monitor.finish('canceled')
    expect(rest).toHaveLength(1)
    expect(rest[0]?.runId).toBe('run-2')
    expect(rest[0]?.status).toBe('unresolved')
  })

  it('reports the most recently stepped run as the state, and releases a run on request', () => {
    const monitor = createMonitor({ rules: [approval] })
    monitor.step(at('run-1', 0, 'tool.result', 'approve'))
    monitor.step(at('run-2', 0, 'tool.call', 'transfer'))
    expect(monitor.state[0]?.status).toBe('violated')

    monitor.release('run-2')
    expect(monitor.state).toStrictEqual(monitor.initialState)
    expect(monitor.stateFor('run-2')).toStrictEqual(monitor.initialState)
    expect(monitor.stateFor('run-1')[0]?.status).toBe('satisfied')
  })
})

describe('a proposition that throws', () => {
  const brittle = (message: string): Rule => ({
    id: 'BRITTLE-01',
    description: 'never a, judged by a predicate that blows up on b',
    formula: LTL.always(
      LTL.not(
        P.custom('brittle', (event) => {
          if (event.name === 'b') throw new Error(message)
          return event.name === 'a'
        }),
      ),
    ),
  })

  it('reads as a non-match instead of crashing the transition', () => {
    const monitor = createMonitor({ rules: [brittle('boom')] })
    expect(() => monitor.step({ runId: 'r', seq: 0, ts: 0, kind: 'tool.call', name: 'b' })).not.toThrow()
    expect(monitor.state[0]?.status).toBe('satisfied')

    // The predicate still works where it does not throw.
    monitor.step({ runId: 'r', seq: 1, ts: 1, kind: 'tool.call', name: 'a' })
    expect(monitor.state[0]?.status).toBe('violated')
  })

  it('reports the throw through onPredicateError with the rule and the event', () => {
    const seen: { ruleId: string; message: string; seq: number }[] = []
    const monitor = createMonitor({
      rules: [brittle('kaboom')],
      onPredicateError: (error, context) =>
        seen.push({ ruleId: context.ruleId, message: (error as Error).message, seq: context.event.seq }),
    })

    monitor.step({ runId: 'r', seq: 0, ts: 0, kind: 'tool.call', name: 'b' })
    expect(seen).toEqual([{ ruleId: 'BRITTLE-01', message: 'kaboom', seq: 0 }])
  })

  it('swallows a hook that itself throws, and stays pure under peek', () => {
    const monitor = createMonitor({
      rules: [brittle('pop')],
      onPredicateError: () => {
        throw new Error('telemetry died')
      },
    })
    const candidate: TraceEvent = { runId: 'r', seq: 0, ts: 0, kind: 'tool.call', name: 'b' }
    expect(() => monitor.peek(candidate)).not.toThrow()
    expect(monitor.state).toStrictEqual(monitor.initialState)
    expect(() => monitor.step(candidate)).not.toThrow()
  })
})
