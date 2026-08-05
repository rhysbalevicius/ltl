import { describe, expect, it } from 'vitest'
import {
  createMonitor,
  EXTREME_BOUND_THRESHOLD,
  lintRules,
  LTL,
  P,
  Patterns,
  Presets,
  validateRules,
  ValidationError,
} from '../src/index.js'
import type { Rule } from '../src/index.js'

const answered = (within: number): Rule => ({
  id: 'OBS-01',
  description: 'every call is answered',
  formula: LTL.always(LTL.implies(P.toolCall(), LTL.eventually(P.toolResult(), { within }))),
})

describe('unbounded liveness is rejected at construction', () => {
  const expectAddABound = (error: unknown, path: string) => {
    expect(error).toBeInstanceOf(ValidationError)
    const issue = (error as ValidationError).issues.find((candidate) => candidate.path === path)
    expect(issue?.message).toContain('`eventually` requires a bound')
    expect(issue?.message).toContain('LTL.eventually(f, { within: k })')
    expect(issue?.message).toContain('formula progression')
  }

  it('names the fix at the combinator call site', () => {
    try {
      ;(LTL.eventually as (f: unknown) => unknown)(P.toolResult())
      expect.unreachable('construction should have been rejected')
    } catch (error) {
      expectAddABound(error, 'within')
    }
  })

  it('names the fix when the rule arrived as data', () => {
    const asData: Rule = {
      id: 'OBS-01',
      description: 'every call is answered',
      formula: {
        kind: 'always',
        operand: {
          kind: 'implies',
          antecedent: LTL.atom(P.toolCall()),
          consequent: { kind: 'eventually', operand: LTL.atom(P.toolResult()) } as never,
        },
      },
    }
    try {
      createMonitor({ rules: [asData] })
      expect.unreachable('construction should have been rejected')
    } catch (error) {
      expectAddABound(error, 'rules[0].formula.operand.consequent.within')
    }
  })

  it('applies to the pattern and preset layers too', () => {
    expect(() => Patterns.response(P.toolCall(), P.toolResult(), { within: 0 })).toThrow(ValidationError)
    expect(() =>
      Presets.respondWithin(P.toolCall(), P.toolResult(), { within: -1 }),
    ).toThrow(ValidationError)
  })
})

describe('the extreme-bound lint', () => {
  it('fires above the threshold and stays quiet at it', () => {
    expect(lintRules([answered(EXTREME_BOUND_THRESHOLD)])).toEqual([])
    expect(lintRules([answered(EXTREME_BOUND_THRESHOLD + 1)])).toEqual([
      {
        path: 'rules[0].formula.operand.consequent.within',
        code: 'extreme-bound',
        message:
          'a bound of 10001 keeps up to 10002 obligations open per rule; obligation state is O(k), so consider a tighter window',
      },
    ])
    expect(EXTREME_BOUND_THRESHOLD).toBe(10_000)
  })

  it('never blocks construction and reaches the monitor as a warning', () => {
    const monitor = createMonitor({ rules: [answered(50_000)] })
    expect(monitor.warnings.map((warning) => warning.code)).toEqual(['extreme-bound'])
    expect(monitor.rules).toHaveLength(1)
  })
})

describe('the matcher lint', () => {
  it('warns that a proposition written against a newer event model can never match', () => {
    const forward: Rule = {
      id: 'FWD-01',
      description: 'retries are bounded',
      formula: LTL.always(LTL.not(P.event('tool.retry' as never, 'transferFunds'))),
    }
    const warnings = lintRules([forward])
    expect(warnings.map((warning) => warning.code)).toEqual(['unknown-event-kind'])
    expect(warnings[0]?.path).toBe('rules[0].formula.operand.operand.matcher.kind')
    expect(() => createMonitor({ rules: [forward] })).not.toThrow()
  })
})

describe('rule-set validation', () => {
  it('reports metadata and structural problems together, each at its own path', () => {
    const report = validateRules([
      { id: '', description: 'x', formula: LTL.always(P.toolCall('a')) },
      { id: 'DUP', description: 'x', formula: LTL.always(P.toolCall('a')) },
      { id: 'DUP', description: '', formula: LTL.always(P.toolCall('a')) },
    ])
    expect(report.issues.map((issue) => issue.path)).toEqual([
      'rules[0].id',
      'rules[2].id',
      'rules[2].description',
    ])
    expect(report.warnings).toEqual([])
  })

  it('passes a clean pack with no issues and no warnings', () => {
    const report = validateRules([
      Presets.requireBefore('transferFunds', 'approve'),
      Presets.requireHumanBefore('transferFunds'),
      Presets.neverAfter('write_db', 'drop_table'),
      Presets.respondWithin(P.toolCall(), P.toolResult()),
    ])
    expect(report.issues).toEqual([])
    expect(report.warnings).toEqual([])
  })

  it('lints without throwing even when the rule set is malformed', () => {
    expect(lintRules([{ id: '', description: '', formula: LTL.always(P.toolCall('a')) }])).toEqual([])
  })
})
