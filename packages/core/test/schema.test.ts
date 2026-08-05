import Ajv2020 from 'ajv/dist/2020'
import { describe, expect, it } from 'vitest'
import {
  checkTrace,
  describeFormula,
  formulaSchema,
  formulaToJSON,
  LTL,
  P,
  parseFormula,
  Patterns,
  Presets,
  ValidationError,
} from '../src/index.js'
import type { Formula, TraceEvent } from '../src/index.js'

const ajv = new Ajv2020({ strict: true, allErrors: true })
const validate = ajv.compile(formulaSchema)

/** The rule set from the consumer-facing example, plus the whole preset and pattern pack. */
const EXAMPLES: readonly (readonly [label: string, formula: Formula])[] = [
  [
    'SEC-01',
    LTL.always(LTL.implies(P.toolCall('transferFunds'), LTL.once(P.toolResult('approve')))),
  ],
  ['SEC-01 as a preset', Presets.requireBefore('transferFunds', 'approve').formula],
  [
    'OBS-01',
    LTL.always(LTL.implies(P.toolCall(), LTL.eventually(P.toolResult(), { within: 50 }))),
  ],
  ['requireHumanBefore', Presets.requireHumanBefore('transferFunds').formula],
  ['neverAfter', Presets.neverAfter('write_db', 'drop_table').formula],
  ['respondWithin', Presets.respondWithin(P.toolCall(), P.toolResult()).formula],
  ['absence with a window', Patterns.absence(P.toolCall('drop'), { scope: { after: P.toolCall('write'), until: P.toolResult('commit') } })],
  [
    'payload matchers',
    LTL.always(
      LTL.not(
        P.toolCall('transferFunds', {
          amount: P.gt(1000),
          currency: P.oneOf(['USD', 'EUR']),
          'account.id': P.matches('^acct-', 'i'),
          memo: P.exists(),
          status: P.ne('draft'),
        }),
      ),
    ),
  ],
]

describe('the published schema accepts the example rules', () => {
  it.each(EXAMPLES)('validates %s', (_label, formula) => {
    const json = formulaToJSON(formula)
    expect(validate(json), ajv.errorsText(validate.errors)).toBe(true)
  })

  it('is itself a valid draft 2020-12 schema', () => {
    expect(ajv.validateSchema(formulaSchema)).toBe(true)
  })
})

describe('the schema itself rejects malformed formulas', () => {
  const q = { kind: 'atom', matcher: { kind: 'tool.result' } }

  it('rejects an eventually with no bound', () => {
    expect(validate({ kind: 'eventually', operand: q })).toBe(false)
    expect(validate({ kind: 'eventually', operand: q, within: 20 })).toBe(true)
    expect(validate({ kind: 'eventually', operand: q, within: 0 })).toBe(false)
    expect(validate({ kind: 'eventually', operand: q, within: 1.5 })).toBe(false)
  })

  it('rejects an unknown operator', () => {
    expect(validate({ kind: 'until', left: q, right: q })).toBe(false)
    expect(validate({ kind: 'finally', operand: q })).toBe(false)
  })

  it('rejects a nested unbounded eventually, not just a top-level one', () => {
    expect(
      validate({
        kind: 'always',
        operand: { kind: 'implies', antecedent: q, consequent: { kind: 'eventually', operand: q } },
      }),
    ).toBe(false)
  })

  it('rejects stray properties, empty conjunctions, and unknown field operators', () => {
    expect(validate({ kind: 'atom', matcher: { kind: 'tool.call' }, mode: 'deny' })).toBe(false)
    expect(validate({ kind: 'and', operands: [] })).toBe(false)
    expect(validate({ kind: 'atom', matcher: { kind: 'tool.call', payload: { a: { op: 'approx', value: 1 } } } })).toBe(
      false,
    )
    expect(validate({ kind: 'atom', matcher: { kind: 'tool.call', payload: { a: { op: 'gt', value: 'lots' } } } })).toBe(
      false,
    )
  })

  it('rejects an event kind outside the current model, which the runtime parser tolerates', () => {
    expect(validate({ kind: 'atom', matcher: { kind: 'tool.retry' } })).toBe(false)
    expect(() => parseFormula({ kind: 'atom', matcher: { kind: 'tool.retry' } })).not.toThrow()
  })
})

describe('round-tripping a formula through its wire form', () => {
  it.each(EXAMPLES)('reproduces %s', (_label, formula) => {
    const revived = parseFormula(JSON.parse(JSON.stringify(formulaToJSON(formula))))
    expect(describeFormula(revived)).toBe(describeFormula(formula))
    expect(formulaToJSON(revived)).toEqual(formulaToJSON(formula))
  })

  it('produces a rule that monitors identically to the one it came from', () => {
    const original = Presets.requireBefore('transferFunds', 'approve').formula
    const revived = parseFormula(formulaToJSON(original))
    const events: TraceEvent[] = [
      { runId: 'r', seq: 0, ts: 0, kind: 'tool.call', name: 'transferFunds' },
      { runId: 'r', seq: 1, ts: 1, kind: 'tool.result', name: 'approve' },
    ]
    const statuses = (formula: Formula) =>
      checkTrace({ rules: [{ id: 'R', description: 'r', formula }] }, events).map((v) => v.status)
    expect(statuses(revived)).toEqual(statuses(original))
    expect(statuses(revived)).toEqual(['violated', 'violated'])
  })

  it('refuses to serialize a custom predicate', () => {
    const custom = LTL.always(LTL.not(P.custom('bigTransfer', () => false)))
    expect(() => formulaToJSON(custom)).toThrow(ValidationError)
    try {
      formulaToJSON(custom)
    } catch (error) {
      const issue = (error as ValidationError).issues[0]
      expect(issue?.path).toBe('formula.operand.operand')
      expect(issue?.message).toContain('cannot be serialized')
    }
  })
})

describe('parsing reports the same structural rules, rooted at the document', () => {
  const cases: readonly [label: string, value: unknown, path: string, fragment: string][] = [
    [
      'an unbounded eventually',
      { kind: 'always', operand: { kind: 'eventually', operand: { kind: 'atom', matcher: { kind: 'tool.result' } } } },
      'formula.operand.within',
      'requires a bound',
    ],
    [
      'a nested always',
      { kind: 'not', operand: { kind: 'always', operand: { kind: 'atom', matcher: { kind: 'tool.call' } } } },
      'formula.operand',
      'may only appear at the root',
    ],
    [
      'a future operator inside a past one',
      {
        kind: 'once',
        operand: { kind: 'eventually', within: 2, operand: { kind: 'atom', matcher: { kind: 'tool.result' } } },
      },
      'formula.operand',
      'may not contain the future operator',
    ],
    ['an unknown operator', { kind: 'until' }, 'formula.kind', 'unknown operator "until"'],
    [
      'a malformed matcher',
      { kind: 'atom', matcher: { kind: 'tool.call', payload: { amount: { op: 'gt', value: 'lots' } } } },
      'formula.matcher.payload.amount.value',
      'finite number',
    ],
    [
      'a missing operand',
      { kind: 'always' },
      'formula.operand',
      'is missing its `operand`',
    ],
  ]

  it.each(cases)('rejects %s at its own path', (_label, value, path, fragment) => {
    try {
      parseFormula(value)
      expect.unreachable('parseFormula should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError)
      const issues = (error as ValidationError).issues
      const issue = issues.find((candidate) => candidate.path === path)
      expect(issue, `expected an issue at ${path}, got ${JSON.stringify(issues)}`).toBeDefined()
      expect(issue?.message).toContain(fragment)
    }
  })
})
