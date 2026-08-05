import type { RunOutcome, TraceEvent, VerdictEvent, VerdictStatus } from '@rhysbalevicius/ltl-core'
import type { RuleManifestEntry, Summary, TraceManifestEntry } from '@rhysbalevicius/ltl-cli'

export type { RuleManifestEntry, Summary, TraceManifestEntry }
export type { RunOutcome, TraceEvent, VerdictEvent, VerdictStatus }

export const STATUSES: readonly VerdictStatus[] = ['satisfied', 'pending', 'violated', 'unresolved']

/** One trace, ready to render: its manifest entry, its verdict stream, and its events where they were offered. */
export type LoadedTrace = {
  entry: TraceManifestEntry
  verdicts: readonly VerdictEvent[]
  /** Present only when the trace file was loaded alongside the artifacts; the viewer degrades without it. */
  events?: readonly TraceEvent[]
}

export type Artifacts = {
  summary: Summary
  traces: readonly LoadedTrace[]
}

export class ArtifactError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ArtifactError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Reads a summary far enough to trust the fields the viewer indexes by.
 *
 * A viewer that renders a malformed artifact half-way is worse than one that says what is missing, because the half it
 * rendered looks authoritative. Everything checked here is something the timeline or the matrix dereferences.
 */
export function parseSummary(value: unknown): Summary {
  if (!isRecord(value)) throw new ArtifactError('summary.json must contain an object')
  if (typeof value['formatVersion'] !== 'number') {
    throw new ArtifactError('summary.json has no formatVersion; it may not be an ltl artifact')
  }

  const rules = value['rules']
  const traces = value['traces']
  const matrix = value['matrix']
  const counts = value['counts']

  if (!Array.isArray(rules)) throw new ArtifactError('summary.json has no rules manifest')
  if (!Array.isArray(traces)) throw new ArtifactError('summary.json has no traces manifest')
  if (!isRecord(matrix) || !Array.isArray(matrix['cells'])) throw new ArtifactError('summary.json has no matrix')
  if (!isRecord(counts)) throw new ArtifactError('summary.json has no counts')

  const summary = value as unknown as Summary
  const width = summary.matrix.traces.length
  for (const [index, row] of summary.matrix.cells.entries()) {
    if (row.length !== width) {
      throw new ArtifactError(`summary.json matrix row ${index} has ${row.length} cells for ${width} traces`)
    }
  }
  if (summary.matrix.cells.length !== summary.matrix.rules.length) {
    throw new ArtifactError('summary.json matrix has a row count that does not match its rules')
  }

  return summary
}

/** Parses a verdict stream, naming the line that failed rather than the file. */
export function parseVerdicts(text: string, label: string): VerdictEvent[] {
  const verdicts: VerdictEvent[] = []
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      if (index === text.split('\n').length - 1) break
      throw new ArtifactError(`${label}:${index + 1} is not valid JSON`)
    }
    if (!isRecord(parsed) || !isRecord(parsed['rule']) || typeof parsed['seq'] !== 'number') {
      throw new ArtifactError(`${label}:${index + 1} is not a verdict`)
    }
    verdicts.push(parsed as unknown as VerdictEvent)
  }
  return verdicts
}

/** Parses a recorded trace, which the viewer treats as optional enrichment rather than a required artifact. */
export function parseTrace(text: string, label: string): TraceEvent[] {
  const events: TraceEvent[] = []
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue
    try {
      const parsed = JSON.parse(line) as TraceEvent
      if (typeof parsed.seq !== 'number' || typeof parsed.kind !== 'string') {
        throw new ArtifactError(`${label}:${index + 1} is not a trace event`)
      }
      events.push(parsed)
    } catch (error) {
      if (error instanceof ArtifactError) throw error
      if (index === text.split('\n').length - 1) break
      throw new ArtifactError(`${label}:${index + 1} is not valid JSON`)
    }
  }
  return events
}

/** The terminal status of one rule for one trace, read from the matrix rather than recomputed. */
export function cellOf(summary: Summary, ruleId: string, traceId: string): VerdictStatus | undefined {
  const row = summary.matrix.rules.indexOf(ruleId)
  const column = summary.matrix.traces.indexOf(traceId)
  if (row < 0 || column < 0) return undefined
  return summary.matrix.cells[row]?.[column]
}

export function ruleOf(summary: Summary, ruleId: string): RuleManifestEntry | undefined {
  return summary.rules.find((rule) => rule.id === ruleId)
}
