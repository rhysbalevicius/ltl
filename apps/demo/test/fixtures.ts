import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseSummary, parseTrace, parseVerdicts } from '../src/artifact.js'
import type { Summary, TraceEvent, VerdictEvent } from '../src/artifact.js'
import { parseScenarios } from '../src/scenario.js'
import type { Definition, Scenarios } from '../src/scenario.js'

/**
 * The demo's own artifacts, read from disk.
 *
 * These are what `pnpm demo` writes and what the deployed page fetches, so a test that passes against a hand-built fixture
 * and fails against these would be testing the wrong thing.
 */
const ARTIFACTS = join(import.meta.dirname, '..', 'public', 'demo')

const read = (name: string): string => readFileSync(join(ARTIFACTS, name), 'utf8')

export const scenarios = (): Scenarios => parseScenarios(JSON.parse(read('scenarios.json')))

export const summary = (): Summary => parseSummary(JSON.parse(read('summary.json')))

export function definition(id: string): Definition {
  const found = scenarios().definitions.find((candidate) => candidate.id === id)
  if (found === undefined) throw new Error(`no definition '${id}' in the recorded artifacts`)
  return found
}

export function events(traceId: string): TraceEvent[] {
  return parseTrace(read(`${traceId}.jsonl`), traceId)
}

export function verdicts(traceId: string): VerdictEvent[] {
  return parseVerdicts(read(`${traceId}.verdicts.jsonl`), traceId)
}

export function refusals(traceId: string) {
  const run = scenarios().runs.find((candidate) => candidate.id === traceId)
  if (run === undefined) throw new Error(`no recorded run '${traceId}'`)
  return run.refused
}
