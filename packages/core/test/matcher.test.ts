import { describe, expect, it } from 'vitest'
import {
  compileMatcher,
  describeMatcher,
  isMatcher,
  P,
  parseMatcher,
  toProp,
  validateMatcher,
  ValidationError,
} from '../src/index.js'
import type { Matcher, TraceEvent } from '../src/index.js'

function event(partial: Partial<TraceEvent> & Pick<TraceEvent, 'kind'>): TraceEvent {
  return { runId: 'run-1', seq: 0, ts: 0, ...partial }
}

const CORPUS: readonly Matcher[] = [
  P.toolCall(),
  P.toolCall('transferFunds'),
  P.toolCall('transferFunds', { amount: P.gt(1000) }),
  P.toolCall('transferFunds', { amount: P.gte(1000), currency: P.eq('USD') }),
  P.toolResult('approve', { approved: P.eq(true) }),
  P.toolResult('approve', { 'result.status': P.oneOf(['ok', 'accepted']) }),
  P.stepStart('gatherBalance'),
  P.stepFinish('gatherBalance', { 'balances.0.account': P.matches('^acct-', 'i') }),
  P.runSuspend(),
  P.runResume(),
  P.runFinish({ status: P.ne('canceled') }),
  P.agentMessage({ text: P.exists() }),
  P.event('tool.call', 'fetchRates', { pair: P.matches('^[A-Z]{3}/[A-Z]{3}$') }),
]

describe('matcher round-trip', () => {
  it('survives JSON serialization unchanged', () => {
    for (const matcher of CORPUS) {
      const revived = parseMatcher(JSON.parse(JSON.stringify(matcher)))
      expect(revived).toEqual(matcher)
      expect(JSON.stringify(revived)).toBe(JSON.stringify(matcher))
    }
  })

  it('compiles to a predicate that agrees before and after the round-trip', () => {
    const events: readonly TraceEvent[] = [
      event({ kind: 'tool.call', name: 'transferFunds', payload: { amount: 5000, currency: 'USD' } }),
      event({ kind: 'tool.call', name: 'transferFunds', payload: { amount: 10, currency: 'EUR' } }),
      event({ kind: 'tool.call', name: 'fetchRates', payload: { pair: 'USD/EUR' } }),
      event({ kind: 'tool.result', name: 'approve', payload: { approved: true, result: { status: 'ok' } } }),
      event({ kind: 'step.start', name: 'gatherBalance' }),
      event({ kind: 'step.finish', name: 'gatherBalance', payload: { balances: [{ account: 'ACCT-9' }] } }),
      event({ kind: 'run.suspend' }),
      event({ kind: 'run.resume' }),
      event({ kind: 'run.finish', payload: { status: 'success' } }),
      event({ kind: 'agent.message', payload: { text: 'hello' } }),
      event({ kind: 'agent.message', payload: {} }),
    ]

    for (const matcher of CORPUS) {
      const original = compileMatcher(matcher)
      const revived = compileMatcher(parseMatcher(JSON.parse(JSON.stringify(matcher))))
      expect(revived.name).toBe(original.name)
      for (const candidate of events) {
        expect(revived.predicate(candidate)).toBe(original.predicate(candidate))
      }
    }
  })

  it('renders every matcher in the corpus to a stable proposition name', () => {
    expect(CORPUS.map(describeMatcher)).toEqual([
      'toolCall',
      'toolCall(transferFunds)',
      'toolCall(transferFunds, amount > 1000)',
      'toolCall(transferFunds, amount >= 1000, currency = "USD")',
      'toolResult(approve, approved = true)',
      'toolResult(approve, result.status in ["ok","accepted"])',
      'stepStart(gatherBalance)',
      'stepFinish(gatherBalance, balances.0.account ~ /^acct-/i)',
      'runSuspend',
      'runResume',
      'runFinish(status != "canceled")',
      'agentMessage(text exists)',
      'toolCall(fetchRates, pair ~ /^[A-Z]{3}\\/[A-Z]{3}$/)',
    ])
  })
})

describe('matcher semantics', () => {
  const transfer = event({
    kind: 'tool.call',
    name: 'transferFunds',
    payload: { amount: 5000, currency: 'USD', memo: null, nested: { deep: { flag: true } } },
  })

  it('requires kind, name, and every payload field to match', () => {
    expect(compileMatcher(P.toolCall()).predicate(transfer)).toBe(true)
    expect(compileMatcher(P.toolCall('transferFunds')).predicate(transfer)).toBe(true)
    expect(compileMatcher(P.toolCall('approve')).predicate(transfer)).toBe(false)
    expect(compileMatcher(P.toolResult('transferFunds')).predicate(transfer)).toBe(false)
    expect(
      compileMatcher(P.toolCall('transferFunds', { amount: P.gt(1000), currency: P.eq('EUR') })).predicate(transfer),
    ).toBe(false)
  })

  it('reads dotted paths and treats a missing or mistyped field as no match', () => {
    expect(compileMatcher(P.toolCall(undefined, { 'nested.deep.flag': P.eq(true) })).predicate(transfer)).toBe(true)
    expect(compileMatcher(P.toolCall(undefined, { 'nested.missing.flag': P.exists() })).predicate(transfer)).toBe(false)
    expect(compileMatcher(P.toolCall(undefined, { currency: P.gt(1) })).predicate(transfer)).toBe(false)
    expect(compileMatcher(P.toolCall(undefined, { amount: P.matches('5000') })).predicate(transfer)).toBe(false)
  })

  it('distinguishes an explicit null from an absent field', () => {
    expect(compileMatcher(P.toolCall(undefined, { memo: P.exists() })).predicate(transfer)).toBe(true)
    expect(compileMatcher(P.toolCall(undefined, { memo: P.eq(null) })).predicate(transfer)).toBe(true)
    expect(compileMatcher(P.toolCall(undefined, { absent: P.exists() })).predicate(transfer)).toBe(false)
    expect(compileMatcher(P.toolCall(undefined, { absent: P.ne('anything') })).predicate(transfer)).toBe(false)
  })

  it('compares objects and arrays structurally', () => {
    const shaped = event({ kind: 'tool.call', name: 'send', payload: { to: ['a', 'b'], opts: { retry: 2 } } })
    expect(compileMatcher(P.toolCall('send', { to: P.eq(['a', 'b']) })).predicate(shaped)).toBe(true)
    expect(compileMatcher(P.toolCall('send', { to: P.eq(['b', 'a']) })).predicate(shaped)).toBe(false)
    expect(compileMatcher(P.toolCall('send', { opts: P.eq({ retry: 2 }) })).predicate(shaped)).toBe(true)
    expect(compileMatcher(P.toolCall('send', { opts: P.eq({ retry: 2, extra: 1 }) })).predicate(shaped)).toBe(false)
  })

  it('never throws on hostile payloads', () => {
    const predicate = compileMatcher(P.toolCall('x', { 'a.b.c': P.gt(1) })).predicate
    for (const payload of [undefined, null, 'string', 42, [], { a: null }, { a: { b: 7 } }]) {
      expect(predicate(event({ kind: 'tool.call', name: 'x', payload }))).toBe(false)
    }
  })
})

describe('unknown-kind tolerance', () => {
  it('ignores events of kinds the matcher does not reference', () => {
    const future = { runId: 'run-1', seq: 0, ts: 0, kind: 'tool.retry', name: 'transferFunds' } as unknown as TraceEvent
    expect(compileMatcher(P.toolCall('transferFunds')).predicate(future)).toBe(false)
    expect(compileMatcher(P.toolCall()).predicate(future)).toBe(false)
  })

  it('parses a matcher written against a newer event model, warning rather than rejecting', () => {
    const forward = { kind: 'tool.retry', name: 'transferFunds' }
    const report = validateMatcher(forward)
    expect(report.issues).toEqual([])
    expect(report.warnings).toEqual([
      {
        path: 'matcher.kind',
        code: 'unknown-event-kind',
        message:
          "'tool.retry' is outside the current event model, so this proposition can never match; check for a typo or a newer adapter",
      },
    ])

    const prop = compileMatcher(parseMatcher(forward))
    expect(prop.name).toBe('tool.retry(transferFunds)')
    expect(prop.predicate(event({ kind: 'tool.call', name: 'transferFunds' }))).toBe(false)
  })
})

describe('malformed matchers', () => {
  const cases: readonly [label: string, value: unknown, path: string, fragment: string][] = [
    ['a non-object', 'tool.call', 'matcher', 'expected a matcher object'],
    ['a missing kind', {}, 'matcher.kind', 'non-empty event kind'],
    ['an empty kind', { kind: '' }, 'matcher.kind', 'non-empty event kind'],
    ['a non-string name', { kind: 'tool.call', name: 7 }, 'matcher.name', 'non-empty tool or step name'],
    ['a stray property', { kind: 'tool.call', mode: 'deny' }, 'matcher.mode', 'unknown matcher property'],
    ['a non-object payload', { kind: 'tool.call', payload: [] }, 'matcher.payload', 'object of field matchers'],
    [
      'a payload field that is not a matcher',
      { kind: 'tool.call', payload: { amount: 1000 } },
      'matcher.payload.amount',
      'expected a field matcher object',
    ],
    [
      'an unknown field operator',
      { kind: 'tool.call', payload: { amount: { op: 'approx', value: 1000 } } },
      'matcher.payload.amount.op',
      "unknown operator 'approx'",
    ],
    [
      'a non-numeric bound',
      { kind: 'tool.call', payload: { amount: { op: 'gt', value: '1000' } } },
      'matcher.payload.amount.value',
      "operator 'gt' requires a finite number",
    ],
    [
      'an empty oneOf',
      { kind: 'tool.call', payload: { status: { op: 'oneOf', values: [] } } },
      'matcher.payload.status.values',
      'at least one value',
    ],
    [
      'an invalid regular expression',
      { kind: 'tool.call', payload: { pair: { op: 'matches', pattern: '([' } } },
      'matcher.payload.pair.pattern',
      'invalid regular expression',
    ],
  ]

  it.each(cases)('rejects %s at the offending path', (_label, value, path, fragment) => {
    expect(isMatcher(value)).toBe(false)
    expect(() => parseMatcher(value)).toThrow(ValidationError)

    try {
      parseMatcher(value)
      expect.unreachable('parseMatcher should have thrown')
    } catch (error) {
      const validation = error as ValidationError
      const issue = validation.issues.find((candidate) => candidate.path === path)
      expect(issue, `expected an issue at ${path}, got ${JSON.stringify(validation.issues)}`).toBeDefined()
      expect(issue?.message).toContain(fragment)
      expect(validation.message).toContain(path)
    }
  })

  it('reports every issue at once rather than stopping at the first', () => {
    try {
      parseMatcher({ kind: 42, name: '', payload: { a: { op: 'gt' }, b: { op: 'nope' } } })
      expect.unreachable('parseMatcher should have thrown')
    } catch (error) {
      const paths = (error as ValidationError).issues.map((issue) => issue.path)
      expect(paths).toEqual([
        'matcher.kind',
        'matcher.name',
        'matcher.payload.a.value',
        'matcher.payload.b.op',
      ])
    }
  })
})

describe('authoring forms', () => {
  it('accepts a matcher or a custom prop and yields one shape', () => {
    const fromMatcher = toProp(P.toolCall('transferFunds'))
    const fromCustom = toProp(
      P.custom('bigTransfer', (e) => e.kind === 'tool.call' && (e.payload as { amount?: number }).amount === 5000),
    )

    expect(fromMatcher.name).toBe('toolCall(transferFunds)')
    expect(fromCustom.name).toBe('bigTransfer')

    const big = event({ kind: 'tool.call', name: 'transferFunds', payload: { amount: 5000 } })
    expect(fromMatcher.predicate(big)).toBe(true)
    expect(fromCustom.predicate(big)).toBe(true)
  })
})

describe('field matchers that would misbehave at runtime', () => {
  it('rejects the stateful regular-expression flags, which alternate on identical events', () => {
    const stateful = { kind: 'tool.call', payload: { url: { op: 'matches', pattern: '^https:', flags: 'g' } } }
    const report = validateMatcher(stateful)
    expect(report.issues[0]?.path).toBe('matcher.payload.url.flags')
    expect(report.issues[0]?.message).toContain('stateful')
    expect(validateMatcher({ ...stateful, payload: { url: { op: 'matches', pattern: '^https:', flags: 'y' } } }).issues)
      .toHaveLength(1)
    expect(validateMatcher({ ...stateful, payload: { url: { op: 'matches', pattern: '^https:', flags: 'i' } } }).issues)
      .toEqual([])
  })

  it('gives the same answer however many times it is asked', () => {
    const predicate = compileMatcher(P.toolCall('t', { url: P.matches('^https:', 'i') })).predicate
    const request = event({ kind: 'tool.call', name: 't', payload: { url: 'https://a.example' } })
    expect([predicate(request), predicate(request), predicate(request), predicate(request)]).toEqual([
      true,
      true,
      true,
      true,
    ])
  })

  it('keeps a payload field named __proto__ as a real constraint', () => {
    // Built through JSON, which is how such a key actually arrives; an object literal would set the prototype instead.
    const matcher = parseMatcher(JSON.parse('{"kind":"tool.call","payload":{"__proto__":{"op":"exists"}}}'))
    expect(Object.keys(matcher.payload ?? {})).toEqual(['__proto__'])

    const prop = compileMatcher(matcher)
    expect(prop.name).toBe('toolCall(__proto__ exists)')
    expect(prop.predicate(event({ kind: 'tool.call', name: 'x', payload: { safe: 1 } }))).toBe(false)
    expect(prop.predicate(event({ kind: 'tool.call', name: 'x', payload: JSON.parse('{"__proto__": 1}') }))).toBe(true)
  })
})
