import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseSummary, parseVerdicts } from '../src/artifact.js'
import type { RuleManifestEntry, Summary } from '../src/artifact.js'
import { fragmentsOf, highlight } from '../src/highlight.js'

const SAMPLE = join(import.meta.dirname, '..', 'public', 'demo')
const summary: Summary = parseSummary(JSON.parse(readFileSync(join(SAMPLE, 'summary.json'), 'utf8')))

function rule(id: string): RuleManifestEntry {
  return summary.rules.find((candidate) => candidate.id === id) as RuleManifestEntry
}

describe('marking the failing subterm inside a rule', () => {
  it('marks exactly the term the engine blamed', () => {
    const marked = highlight(rule('SEC-01'), 'O toolResult(queryMetrics)')
    expect(marked.text).toBe('G(toolCall(restartService) -> O toolResult(queryMetrics))')
    expect(marked.text.slice(marked.span?.start, marked.span?.end)).toBe('O toolResult(queryMetrics)')
  })

  it('splits the rule into the run before, the term, and the run after', () => {
    const fragments = fragmentsOf(highlight(rule('SEC-01'), 'O toolResult(queryMetrics)'))
    expect(fragments.map((fragment) => fragment.blamed)).toEqual([false, true, false])
    expect(fragments.map((fragment) => fragment.text).join('')).toBe(
      'G(toolCall(restartService) -> O toolResult(queryMetrics))',
    )
  })

  it('marks a whole-rule blame as a single term', () => {
    const marked = highlight(rule('SAFE-01'), '!toolCall(purgeLogs)')
    expect(marked.text.slice(marked.span?.start, marked.span?.end)).toBe('!toolCall(purgeLogs)')
  })

  it('marks nothing when the verdict named nothing', () => {
    expect(highlight(rule('SEC-01'), undefined).span).toBeUndefined()
    expect(fragmentsOf(highlight(rule('SEC-01'), undefined))).toEqual([
      { text: 'G(toolCall(restartService) -> O toolResult(queryMetrics))', blamed: false },
    ])
  })

  it('marks only a real subterm, never a fragment that merely appears in the text', () => {
    // `toolCall(a` is a substring of the printed rule but is not a subformula; a search would happily mark it.
    const marked = highlight(rule('SEC-01'), 'toolCall(restartService')
    expect(marked.span).toBeUndefined()
  })

  it('marks each operand of a rule that prints the same term twice', () => {
    const repeated: RuleManifestEntry = {
      id: 'R',
      description: 'r',
      mode: 'observe',
      text: 'G(toolCall(a) | toolCall(a))',
      formula: {
        kind: 'always',
        operand: {
          kind: 'or',
          operands: [
            { kind: 'atom', matcher: { kind: 'tool.call', name: 'a' } },
            { kind: 'atom', matcher: { kind: 'tool.call', name: 'a' } },
          ],
        },
      },
    }
    const marked = highlight(repeated, 'toolCall(a)')
    expect(marked.text.slice(marked.span?.start, marked.span?.end)).toBe('toolCall(a)')
  })

  it('falls back to the printed text for a rule that could not be serialized', () => {
    const custom: RuleManifestEntry = {
      id: 'CODE-01',
      description: 'r',
      mode: 'observe',
      text: 'G(!overLimit)',
    }
    const marked = highlight(custom, '!overLimit')
    expect(marked.text.slice(marked.span?.start, marked.span?.end)).toBe('!overLimit')
  })

  it('marks nothing rather than guessing when the term is not in the rule', () => {
    expect(highlight(rule('SEC-01'), 'F<=9 toolCall(nowhere)').span).toBeUndefined()
  })

  it('shows the same rule text the manifest recorded', () => {
    // The text is re-rendered so it cannot drift from the spans; if it drifted from the manifest, one of them is stale.
    for (const entry of summary.rules) {
      expect(highlight(entry, undefined).text, entry.id).toBe(entry.text)
    }
  })
})

describe('every cause in the sample is markable', () => {
  it('lands on a real span of its own rule', () => {
    // The engine labels a subformula with the printer's own span, so a cause that cannot be found is a broken contract.
    for (const entry of summary.traces) {
      const verdicts = parseVerdicts(readFileSync(join(SAMPLE, entry.verdicts), 'utf8'), entry.verdicts)
      for (const verdict of verdicts) {
        if (verdict.cause === undefined) continue
        const marked = highlight(rule(verdict.rule.id), verdict.cause.subformula)
        expect(marked.span, `${verdict.rule.id}: ${verdict.cause.subformula}`).toBeDefined()
        expect(marked.text.slice(marked.span?.start, marked.span?.end)).toBe(verdict.cause.subformula)
      }
    }
  })
})
