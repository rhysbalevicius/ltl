import { describe, expect, it } from 'vitest'
import { describeFormula, LTL, P, Patterns, Presets, renderFormula } from '../src/index.js'
import type { Formula } from '../src/index.js'

const a = P.toolCall('a')
const b = P.toolResult('b')
const c = P.toolCall('c')

const p = P.custom('p', () => true)
const q = P.custom('q', () => true)

const transfer = P.toolCall('transferFunds')
const approve = P.toolResult('approve')

/** The rule set a consuming developer writes, spelled out at each of the three authoring layers. */
const CORPUS: readonly (readonly [label: string, formula: Formula])[] = [
  ['reference shape', LTL.always(LTL.implies(p, LTL.eventually(q, { within: 20 })))],
  ['SEC-01, combinators', LTL.always(LTL.implies(transfer, LTL.once(approve)))],
  ['SEC-01, preset', Presets.requireBefore('transferFunds', 'approve').formula],
  [
    'OBS-01, combinators',
    LTL.always(LTL.implies(P.toolCall(), LTL.eventually(P.toolResult(), { within: 50 }))),
  ],

  ['preset requireBefore', Presets.requireBefore('transferFunds', 'approve').formula],
  ['preset requireHumanBefore', Presets.requireHumanBefore('transferFunds').formula],
  ['preset neverAfter', Presets.neverAfter('write_db', 'drop_table').formula],
  ['preset respondWithin', Presets.respondWithin(P.toolCall(), P.toolResult()).formula],

  ['pattern absence, globally', Patterns.absence(a)],
  ['pattern absence, after', Patterns.absence(a, { scope: { after: b } })],
  ['pattern absence, before', Patterns.absence(a, { scope: { before: b } })],
  ['pattern absence, after until', Patterns.absence(a, { scope: { after: b, until: c } })],
  ['pattern precedence', Patterns.precedence(b, a)],
  ['pattern response', Patterns.response(a, b, { within: 5 })],

  ['operator not', LTL.not(a)],
  ['operator not, compound', LTL.not(LTL.and(a, b))],
  ['operator and', LTL.and(a, b, c)],
  ['operator or', LTL.or(a, b)],
  ['operator implies', LTL.implies(a, b)],
  ['operator always', LTL.always(a)],
  ['operator prev', LTL.prev(a)],
  ['operator once', LTL.once(a)],
  ['operator historically', LTL.historically(a)],
  ['operator since', LTL.since(a, b)],
  ['operator next', LTL.next(a)],
  ['operator eventually', LTL.eventually(a, { within: 3 })],

  ['precedence, and inside or', LTL.or(LTL.and(a, b), c)],
  ['precedence, or inside and', LTL.and(LTL.or(a, b), c)],
  ['precedence, implies inside and', LTL.and(LTL.implies(a, b), c)],
  ['precedence, implies inside implies', LTL.implies(a, LTL.implies(b, c))],
  ['precedence, implies as antecedent', LTL.implies(LTL.implies(a, b), c)],
  ['precedence, since inside implies', LTL.implies(LTL.since(a, b), c)],
  ['precedence, nested temporal', LTL.always(LTL.implies(LTL.once(a), LTL.not(LTL.prev(b))))],
  [
    'precedence, everything at once',
    LTL.always(
      LTL.implies(
        LTL.and(a, LTL.once(b)),
        LTL.or(LTL.eventually(c, { within: 4 }), LTL.not(LTL.next(b))),
      ),
    ),
  ],
]

describe('pretty-printer goldens', () => {
  it('renders the whole corpus as recorded', async () => {
    const width = Math.max(...CORPUS.map(([label]) => label.length))
    const table = CORPUS.map(([label, formula]) => `${label.padEnd(width)}  ${describeFormula(formula)}`).join('\n')
    await expect(`${table}\n`).toMatchFileSnapshot('./__golden__/pretty-printer.txt')
  })

  it('renders the reference shape verbatim', () => {
    expect(describeFormula(CORPUS[0]?.[1] as Formula)).toBe('G(p -> F<=20 q)')
  })
})

describe('subformula spans', () => {
  const formula = LTL.always(LTL.implies(transfer, LTL.once(approve)))
  const rendered = renderFormula(formula)

  it('agrees with the plain rendering', () => {
    expect(rendered.text).toBe(describeFormula(formula))
    expect(rendered.text).toBe('G(toolCall(transferFunds) -> O toolResult(approve))')
  })

  it('slices back to exactly the text each span claims', () => {
    for (const span of rendered.spans) {
      expect(rendered.text.slice(span.start, span.end)).toBe(span.text)
    }
  })

  it('covers every subformula once, keyed by the same paths validation reports', () => {
    expect(rendered.spans.map((span) => `${span.path} ${span.kind} ${span.text}`)).toEqual([
      'formula always G(toolCall(transferFunds) -> O toolResult(approve))',
      'formula.operand implies toolCall(transferFunds) -> O toolResult(approve)',
      'formula.operand.antecedent atom toolCall(transferFunds)',
      'formula.operand.consequent once O toolResult(approve)',
      'formula.operand.consequent.operand atom toolResult(approve)',
    ])
  })

  it('locates the failing subterm a violation names', () => {
    const failing = 'O toolResult(approve)'
    const span = rendered.spans.find((candidate) => candidate.text === failing)
    expect(span).toBeDefined()
    expect(rendered.text.slice(span?.start, span?.end)).toBe(failing)
    expect(span?.start).toBe(29)
  })

  it('accounts for parentheses it added, in a formula that needs them', () => {
    const wrapped = renderFormula(LTL.and(LTL.or(a, b), c))
    expect(wrapped.text).toBe('(toolCall(a) | toolResult(b)) & toolCall(c)')
    for (const span of wrapped.spans) {
      expect(wrapped.text.slice(span.start, span.end)).toBe(span.text)
    }
    expect(wrapped.spans.find((span) => span.kind === 'or')?.text).toBe('(toolCall(a) | toolResult(b))')
  })
})
