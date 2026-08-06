import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { TraceEvent } from '@rhysbalevicius/ltl-core'

export type JsonlRecorderOptions = {
  /** Full path to write. Takes precedence over `dir`. */
  path?: string
  /** Directory to write `<runId>.jsonl` into. */
  dir?: string
  runId: string
}

export interface JsonlRecorder {
  readonly path: string
  readonly count: number
  record(event: TraceEvent): void
}

/**
 * Appends every committed event to one file per run, one JSON object per line.
 *
 * This captures a fixture, and it belongs where a test runs rather than where an agent does — which is why it is reached
 * through `@rhysbalevicius/ltl-mastra/testing` rather than from the guard's own entry. A deployment has no use for it: what a
 * running system wants from this library is the verdict at the moment it is decided, not a file to read afterwards.
 *
 * Append-on-commit rather than buffer-and-flush: a run that is killed mid-flight still leaves the prefix it got through, which
 * is exactly the case a trace is most wanted for.
 */
export function createJsonlRecorder(options: JsonlRecorderOptions): JsonlRecorder {
  const path = options.path ?? join(options.dir ?? '.', `${options.runId}.jsonl`)
  mkdirSync(dirname(path), { recursive: true })
  let count = 0

  return {
    path,
    get count() {
      return count
    },
    record: (event) => {
      appendFileSync(path, `${JSON.stringify(event)}\n`)
      count += 1
    },
  }
}

/**
 * Reads a recorded trace back, skipping blank lines.
 *
 * A run killed mid-append leaves a final line with no newline and half an object on it. That prefix is the case a trace is
 * most wanted for, so the last line is allowed to be unparseable and is dropped; an unparseable line anywhere earlier is real
 * corruption and still throws.
 */
export function readJsonlTrace(path: string): TraceEvent[] {
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')

  const events: TraceEvent[] = []
  for (const [index, line] of lines.entries()) {
    try {
      events.push(JSON.parse(line) as TraceEvent)
    } catch (error) {
      if (index < lines.length - 1) throw error
    }
  }
  return events
}
