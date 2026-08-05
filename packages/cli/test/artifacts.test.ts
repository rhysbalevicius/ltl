import { describe, expect, it } from 'vitest'
import { buildArtifacts, outcomeOf, toJsonl } from '../src/artifacts.js'
import { CANCELED, CLEAN, CORPUS, SPEC, VIOLATING } from './fixtures/corpus.js'

const artifacts = buildArtifacts(SPEC, CORPUS)

describe('summary goldens', () => {
  it('records the whole corpus as expected', async () => {
    await expect(`${JSON.stringify(artifacts.summary, null, 2)}\n`).toMatchFileSnapshot(
      './__golden__/summary.json',
    )
  })

  it('records each trace verdict stream as expected', async () => {
    for (const [id, verdicts] of artifacts.verdicts) {
      await expect(toJsonl(verdicts)).toMatchFileSnapshot(`./__golden__/${id}.verdicts.jsonl`)
    }
  })
})

describe('run outcome', () => {
  it('reads the closing event and treats a trace that just stops as canceled', () => {
    expect(outcomeOf(CLEAN)).toBe('completed')
    expect(outcomeOf(CANCELED)).toBe('canceled')
    expect(outcomeOf([])).toBe('canceled')
    expect(
      outcomeOf([{ runId: 'r', seq: 0, ts: 0, kind: 'run.finish', payload: { status: 'failed' } }]),
    ).toBe('errored')
    expect(
      outcomeOf([{ runId: 'r', seq: 0, ts: 0, kind: 'run.finish', payload: { status: 'bailed' } }]),
    ).toBe('canceled')
  })
})

describe('the matrix', () => {
  const { matrix, counts } = artifacts.summary

  it('has a row per rule and check and a column per trace', () => {
    expect(matrix.rules).toEqual(['SEC-01', 'OBS-01', 'SAFE-01', 'CODE-01', 'CHECK/loop/3', 'CHECK/call-budget/6'])
    expect(matrix.traces).toEqual(['clean', 'violating', 'canceled', 'looping', 'over-limit'])
    expect(matrix.cells).toHaveLength(matrix.rules.length)
    for (const row of matrix.cells) expect(row).toHaveLength(matrix.traces.length)
  })

  it('places each rule against each trace where a reader would expect it', () => {
    const cell = (rule: string, trace: string) =>
      matrix.cells[matrix.rules.indexOf(rule)]?.[matrix.traces.indexOf(trace)]

    expect(cell('SEC-01', 'clean')).toBe('satisfied')
    expect(cell('SEC-01', 'violating')).toBe('violated')
    expect(cell('SAFE-01', 'violating')).toBe('violated')
    expect(cell('SAFE-01', 'clean')).toBe('satisfied')
    expect(cell('CODE-01', 'over-limit')).toBe('violated')
    expect(cell('CHECK/loop/3', 'looping')).toBe('violated')
    expect(cell('CHECK/loop/3', 'clean')).toBe('satisfied')
    expect(cell('CHECK/call-budget/6', 'looping')).toBe('satisfied')
  })

  it('leaves an obligation open in a killed run unresolved rather than violated', () => {
    const cell = (rule: string, trace: string) =>
      matrix.cells[matrix.rules.indexOf(rule)]?.[matrix.traces.indexOf(trace)]
    expect(cell('OBS-01', 'canceled')).toBe('unresolved')
    expect(cell('OBS-01', 'clean')).toBe('satisfied')
  })

  it('counts cells by status, with unresolved on its own', () => {
    const total = matrix.rules.length * matrix.traces.length
    expect(counts.satisfied + counts.violated + counts.pending + counts.unresolved).toBe(total)
    expect(counts.unresolved).toBe(1)
    expect(counts.violated).toBeGreaterThan(0)
    expect(Object.keys(counts).sort()).toEqual(['pending', 'satisfied', 'unresolved', 'violated'])
  })
})

describe('the rules manifest', () => {
  const { rules } = artifacts.summary

  it('carries the printed form for every rule and the serialized form where one exists', () => {
    const sec01 = rules.find((rule) => rule.id === 'SEC-01')
    expect(sec01?.text).toBe('G(toolCall(transferFunds) -> O toolResult(approve))')
    expect(sec01?.formula).toBeDefined()
    expect(sec01?.mode).toBe('suspend')

    const predicateRule = rules.find((rule) => rule.id === 'CODE-01')
    expect(predicateRule?.text).toBe('G(!overLimit)')
    expect(predicateRule?.formula).toBeUndefined()
  })

  it('lists the native checks alongside the rules, indistinguishably', () => {
    const check = rules.find((rule) => rule.id === 'CHECK/loop/3')
    expect(check).toEqual({
      id: 'CHECK/loop/3',
      description: 'no tool call repeats identically 3 times in a row',
      mode: 'observe',
      text: 'loop(n=3)',
    })
  })

  it('resolves modes through the global default', () => {
    expect(rules.find((rule) => rule.id === 'SAFE-01')?.mode).toBe('deny')
    expect(rules.find((rule) => rule.id === 'OBS-01')?.mode).toBe('observe')
  })
})

describe('the content hash', () => {
  it('is stable for the same inputs', () => {
    expect(buildArtifacts(SPEC, CORPUS).summary.contentHash).toBe(artifacts.summary.contentHash)
  })

  it('changes when a trace changes', () => {
    const altered = CORPUS.map((trace) =>
      trace.id === 'clean' ? { id: 'clean', events: [...CLEAN, ...VIOLATING] } : trace,
    )
    expect(buildArtifacts(SPEC, altered).summary.contentHash).not.toBe(artifacts.summary.contentHash)
  })

  it('changes when the rule set changes', () => {
    const withoutOneRule = { ...SPEC, rules: SPEC.rules.slice(1) }
    expect(buildArtifacts(withoutOneRule, CORPUS).summary.contentHash).not.toBe(
      artifacts.summary.contentHash,
    )
  })

  it('changes when a rule keeps its id but changes meaning', () => {
    const retargeted = {
      ...SPEC,
      rules: SPEC.rules.map((rule) =>
        rule.id === 'SEC-01' ? { ...rule, description: 'transferFunds requires a prior sign-off' } : rule,
      ),
    }
    expect(buildArtifacts(retargeted, CORPUS).summary.contentHash).not.toBe(artifacts.summary.contentHash)
  })
})

describe('the verdict streams', () => {
  it('names one file per trace and stamps the format version once', () => {
    expect(artifacts.summary.traces.map((trace) => trace.verdicts)).toEqual([
      'clean.verdicts.jsonl',
      'violating.verdicts.jsonl',
      'canceled.verdicts.jsonl',
      'looping.verdicts.jsonl',
      'over-limit.verdicts.jsonl',
    ])
    expect(artifacts.summary.formatVersion).toBe(1)
  })

  it('reports the offending event position on a violation', () => {
    const stream = artifacts.verdicts.get('violating') ?? []
    const first = stream.find((verdict) => verdict.rule.id === 'SEC-01' && verdict.status === 'violated')
    expect(first?.cause?.event.seq).toBe(0)
    expect(first?.cause?.subformula).toBe('O toolResult(approve)')
    expect(first?.mode).toBe('suspend')
  })

  it('serializes as one JSON object per line, newline terminated', () => {
    const text = toJsonl(artifacts.verdicts.get('clean') ?? [])
    expect(text.endsWith('\n')).toBe(true)
    for (const line of text.trimEnd().split('\n')) expect(() => JSON.parse(line)).not.toThrow()
    expect(toJsonl([])).toBe('')
  })
})
