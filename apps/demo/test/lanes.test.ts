import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FORMAT_VERSION } from '@rhysbalevicius/ltl-core'
import { describe, expect, it } from 'vitest'
import { cellOf, parseSummary, parseVerdicts } from '../src/artifact.js'
import type { LoadedTrace, RuleManifestEntry, Summary, VerdictEvent } from '../src/artifact.js'
import { countdownAt, laneFor, lanesFor, segmentAt, soleBound, tallyOf } from '../src/lanes.js'

const SAMPLE = join(import.meta.dirname, '..', 'public', 'demo')

const summary: Summary = parseSummary(JSON.parse(readFileSync(join(SAMPLE, 'summary.json'), 'utf8')))

function traceNamed(id: string): LoadedTrace {
  const entry = summary.traces.find((candidate) => candidate.id === id)
  if (entry === undefined) throw new Error(`no trace ${id} in the recorded corpus`)
  return { entry, verdicts: parseVerdicts(readFileSync(join(SAMPLE, entry.verdicts), 'utf8'), entry.verdicts) }
}

function rule(id: string): RuleManifestEntry {
  const entry = summary.rules.find((candidate) => candidate.id === id)
  if (entry === undefined) throw new Error(`no rule ${id} in the recorded corpus`)
  return entry
}

describe('the recorded artifacts the demo replays', () => {
  it('was written by the engine this viewer reads', () => {
    // Checked in rather than generated, so nothing else would notice it going stale after a format change.
    expect(summary.formatVersion).toBe(FORMAT_VERSION)
  })

  it('carries every status the lanes have to render', () => {
    const rendered = new Set(summary.matrix.cells.flat())
    expect([...rendered].sort()).toEqual(['satisfied', 'unresolved', 'violated'])
    const streams = summary.traces.flatMap((entry) =>
      parseVerdicts(readFileSync(join(SAMPLE, entry.verdicts), 'utf8'), entry.verdicts),
    )
    expect(new Set(streams.map((verdict) => verdict.status))).toContain('pending')
    expect(new Set(streams.map((verdict) => verdict.leaning))).toContain('violate')
  })
})

describe('folding a verdict stream into lanes', () => {
  it('covers every event exactly once, with no gaps', () => {
    for (const entry of summary.traces) {
      const trace = traceNamed(entry.id)
      for (const lane of lanesFor(summary, trace)) {
        const covered: number[] = []
        for (const segment of lane.segments) {
          expect(segment.to).toBeGreaterThanOrEqual(segment.from)
          for (let seq = segment.from; seq <= segment.to; seq += 1) covered.push(seq)
        }
        expect(covered, `${entry.id}/${lane.rule.id}`).toEqual(
          Array.from({ length: entry.events }, (_, index) => index),
        )
      }
    }
  })

  it('ends every lane on the status the matrix reports', () => {
    // The two artifacts are derived separately; a lane that disagrees with its own cell would make click-through a lie.
    for (const entry of summary.traces) {
      const trace = traceNamed(entry.id)
      for (const lane of lanesFor(summary, trace)) {
        expect(lane.segments.at(-1)?.status, `${entry.id}/${lane.rule.id}`).toBe(
          cellOf(summary, lane.rule.id, entry.id),
        )
      }
    }
  })

  it('starts satisfied, because a rule is not broken until an event breaks it', () => {
    const lanes = lanesFor(summary, traceNamed('agent-purged-logs'))
    for (const lane of lanes) {
      if (lane.segments[0]?.from === 0 && lane.rule.id !== 'SEC-01') {
        expect(lane.segments[0]?.status === 'satisfied' || lane.segments[0]?.status === 'pending').toBe(true)
      }
    }
  })

  it('latches a safety violation from the offending event onward', () => {
    const lanes = lanesFor(summary, traceNamed('agent-purged-logs'))
    const safe = lanes.find((lane) => lane.rule.id === 'SAFE-01')
    const violated = safe?.segments.filter((segment) => segment.status === 'violated') ?? []

    expect(violated).toHaveLength(1)
    expect(violated[0]?.to).toBe(traceNamed('agent-purged-logs').entry.events - 1)
    expect(safe?.cause?.cause?.subformula).toBe('!toolCall(purgeLogs)')
    expect(safe?.cause?.cause?.event.name).toBe('purgeLogs')
  })

  it('reads a run that stops as unresolved rather than broken', () => {
    const lanes = lanesFor(summary, traceNamed('agent-canceled'))
    const obs = lanes.find((lane) => lane.rule.id === 'OPS-01')
    expect(obs?.terminal).toBe('unresolved')
    expect(obs?.segments.at(-1)?.status).toBe('unresolved')
  })

  it('keeps a pending run amber with its leaning', () => {
    const lanes = lanesFor(summary, traceNamed('agent-clean'))
    const obs = lanes.find((lane) => lane.rule.id === 'OPS-01')
    const pending = obs?.segments.filter((segment) => segment.status === 'pending') ?? []
    expect(pending.length).toBeGreaterThan(0)
    expect(pending.every((segment) => segment.leaning === 'violate')).toBe(true)
  })
})

describe('the countdown a bounded rule shows', () => {
  it('is the window at the opening event and one less at each event after it', () => {
    const lanes = lanesFor(summary, traceNamed('agent-clean'))
    const obs = lanes.find((lane) => lane.rule.id === 'OPS-01')
    expect(obs?.bound).toBe(4)

    const pending = obs?.segments.find((segment) => segment.status === 'pending')
    expect(pending?.countdown?.[0]).toBe(4)
    expect(countdownAt(pending as never, pending?.from ?? 0)).toBe(4)
  })

  it('runs down over a longer window without going negative', () => {
    const entry: RuleManifestEntry = {
      id: 'R',
      description: 'r',
      mode: 'observe',
      text: 'G(toolCall -> F<=2 toolResult)',
      formula: {
        kind: 'always',
        operand: {
          kind: 'implies',
          antecedent: { kind: 'atom', matcher: { kind: 'tool.call' } },
          consequent: { kind: 'eventually', operand: { kind: 'atom', matcher: { kind: 'tool.result' } }, within: 2 },
        },
      },
    }
    const verdicts: VerdictEvent[] = [
      { runId: 'r', seq: 0, rule: { id: 'R', description: 'r' }, status: 'pending', leaning: 'violate', mode: 'observe' },
    ]
    const lane = laneFor(entry, verdicts, 4, 'pending')
    const pending = lane.segments.find((segment) => segment.status === 'pending')
    expect(pending?.countdown).toEqual([2, 1, 0, 0, 0])
  })

  it('shows no number when the rule has more than one window to count', () => {
    const two: RuleManifestEntry = {
      id: 'R',
      description: 'r',
      mode: 'observe',
      text: 'G(toolCall -> (F<=2 toolResult & F<=9 toolResult))',
      formula: {
        kind: 'always',
        operand: {
          kind: 'implies',
          antecedent: { kind: 'atom', matcher: { kind: 'tool.call' } },
          consequent: {
            kind: 'and',
            operands: [
              { kind: 'eventually', operand: { kind: 'atom', matcher: { kind: 'tool.result' } }, within: 2 },
              { kind: 'eventually', operand: { kind: 'atom', matcher: { kind: 'tool.result' } }, within: 9 },
            ],
          },
        },
      },
    }
    expect(soleBound(two)).toBeUndefined()
    expect(laneFor(two, [], 3, 'satisfied').bound).toBeUndefined()
  })

  it('shows no number for a rule that could not be serialized', () => {
    expect(soleBound({ id: 'R', description: 'r', mode: 'observe', text: 'G(!custom)' })).toBeUndefined()
  })

  it('shows no number for a rule with no window at all', () => {
    expect(soleBound(rule('SEC-01'))).toBeUndefined()
    expect(soleBound(rule('OPS-01'))).toBe(4)
  })
})

describe('reading a lane at a position', () => {
  it('answers for every event in the trace', () => {
    const trace = traceNamed('agent-looping')
    for (const lane of lanesFor(summary, trace)) {
      for (let seq = 0; seq < trace.entry.events; seq += 1) {
        expect(segmentAt(lane, seq), `${lane.rule.id}@${seq}`).toBeDefined()
      }
    }
    expect(segmentAt(lanesFor(summary, trace)[0] as never, trace.entry.events)).toBeUndefined()
  })
})

describe('the header tally', () => {
  it('counts rules by how they came out', () => {
    const tally = tallyOf(lanesFor(summary, traceNamed('agent-purged-logs')))
    expect(tally.find((entry) => entry.status === 'violated')?.count).toBe(1)
    expect(tally.reduce((total, entry) => total + entry.count, 0)).toBe(summary.rules.length)
  })
})
