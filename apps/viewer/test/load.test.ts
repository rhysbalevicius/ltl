import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ArtifactError, parseSummary, parseTrace, parseVerdicts } from '../src/artifact.js'
import { directoryFromSearch, hashFor, loadFromFiles, routeFromHash } from '../src/load.js'

const SAMPLE = join(import.meta.dirname, '..', 'public', 'sample')
const read = (name: string) => readFileSync(join(SAMPLE, name), 'utf8')

function dropped(names: readonly string[]): Map<string, string> {
  return new Map(names.map((name) => [name, read(name)]))
}

const ALL = [
  'summary.json',
  'clean.verdicts.jsonl',
  'violating.verdicts.jsonl',
  'canceled.verdicts.jsonl',
  'looping.verdicts.jsonl',
  'over-limit.verdicts.jsonl',
]

describe('assembling artifacts from dropped files', () => {
  it('takes the summary and the streams it names', () => {
    const source = loadFromFiles(dropped(ALL))
    expect(source.artifacts.traces.map((trace) => trace.entry.id)).toEqual([
      'clean',
      'violating',
      'canceled',
      'looping',
      'over-limit',
    ])
    expect(source.artifacts.traces.every((trace) => trace.verdicts.length > 0)).toBe(true)
  })

  it('ignores files the summary never mentions', () => {
    const extra = dropped(ALL)
    extra.set('notes.json', '{"unrelated":true}')
    expect(loadFromFiles(extra).artifacts.traces).toHaveLength(5)
  })

  it('takes the recorded traces too, when they were dropped as well', () => {
    const withTraces = dropped([...ALL, 'violating.jsonl'])
    const violating = loadFromFiles(withTraces).artifacts.traces.find((trace) => trace.entry.id === 'violating')
    expect(violating?.events?.[0]?.name).toBe('transferFunds')
    expect(violating?.events?.[0]?.payload).toEqual({ amount: 5000 })
  })

  it('renders without them, because a trace file is enrichment rather than an artifact', () => {
    const violating = loadFromFiles(dropped(ALL)).artifacts.traces.find((trace) => trace.entry.id === 'violating')
    expect(violating?.events).toBeUndefined()
    expect(violating?.verdicts.length).toBeGreaterThan(0)
  })

  it('ignores a trace file that is not one, rather than refusing the whole run', () => {
    // A static host answering a missing path with its own index page is the common case this guards.
    const withJunk = dropped(ALL)
    withJunk.set('violating.jsonl', '<!doctype html>\n<html><body>Not found</body></html>')
    const violating = loadFromFiles(withJunk).artifacts.traces.find((trace) => trace.entry.id === 'violating')
    expect(violating?.events).toBeUndefined()
    expect(violating?.verdicts.length).toBeGreaterThan(0)
  })

  it('says which stream is missing rather than rendering a partial run', () => {
    const short = dropped(ALL.filter((name) => name !== 'canceled.verdicts.jsonl'))
    expect(() => loadFromFiles(short)).toThrow(/canceled/)
  })

  it('says what is missing when there is no summary at all', () => {
    expect(() => loadFromFiles(dropped(['clean.verdicts.jsonl']))).toThrow(ArtifactError)
  })

  it('matches by file name, so a drop from a nested folder still works', () => {
    const nested = new Map([...dropped(ALL)].map(([name, text]) => [`out/run-42/${name}`, text]))
    expect(loadFromFiles(nested).artifacts.traces).toHaveLength(5)
  })
})

describe('refusing a document that is not an artifact', () => {
  it('names the field it could not find', () => {
    expect(() => parseSummary({ rules: [] })).toThrow(/formatVersion/)
    expect(() => parseSummary({ formatVersion: 1 })).toThrow(/rules/)
    expect(() => parseSummary('nope')).toThrow(/object/)
  })

  it('refuses a matrix whose shape does not match its own axes', () => {
    const summary = JSON.parse(read('summary.json')) as { matrix: { cells: unknown[][] } }
    summary.matrix.cells[0] = ['satisfied']
    expect(() => parseSummary(summary)).toThrow(/matrix row 0/)
  })

  it('refuses a verdict stream that is not one', () => {
    expect(() => parseVerdicts('{"seq":0}\n{"seq":1}\n', 'x.jsonl')).toThrow(/x.jsonl:1/)
  })

  it('tolerates a stream that was cut off mid-write', () => {
    const whole = read('clean.verdicts.jsonl')
    const cut = `${whole.slice(0, whole.length - 40)}`
    expect(parseVerdicts(cut, 'clean.verdicts.jsonl').length).toBeGreaterThan(0)
  })

  it('tolerates the same in a recorded trace', () => {
    expect(parseTrace('{"seq":0,"kind":"tool.call"}\n{"seq":1,"kin', 't.jsonl')).toHaveLength(1)
  })
})

describe('the address of what is on screen', () => {
  it('round-trips every route', () => {
    const routes = [
      { view: 'matrix' as const },
      { view: 'timeline' as const, trace: undefined },
      { view: 'timeline' as const, trace: 'over-limit' },
      { view: 'timeline' as const, trace: 'runs/2026-08-05' },
    ]
    for (const route of routes) expect(routeFromHash(hashFor(route))).toEqual(route)
  })

  it('opens the timeline when the address says nothing', () => {
    expect(routeFromHash('')).toEqual({ view: 'timeline', trace: undefined })
    expect(routeFromHash('#')).toEqual({ view: 'timeline', trace: undefined })
    expect(routeFromHash('#/')).toEqual({ view: 'timeline', trace: undefined })
  })

  it('reads the artifact directory a link asked for', () => {
    expect(directoryFromSearch('?artifacts=/ci/run-42')).toBe('/ci/run-42')
    expect(directoryFromSearch('?artifacts=')).toBeUndefined()
    expect(directoryFromSearch('')).toBeUndefined()
  })
})
