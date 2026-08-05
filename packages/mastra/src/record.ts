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

/** Reads a recorded trace back, skipping blank lines so a partially written file still loads. */
export function readJsonlTrace(path: string): TraceEvent[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as TraceEvent)
}
