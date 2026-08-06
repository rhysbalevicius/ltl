import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { createMonitor } from '@rhysbalevicius/ltl-core'
import type { VerdictEvent } from '@rhysbalevicius/ltl-core'
import { buildArtifacts, toJsonl } from './artifacts.js'
import type { Artifacts } from './artifacts.js'
import { ConfigError, loadSpec, loadTraces, toPosix } from './load.js'
import type { LoadedTraceFile } from './load.js'

export type CheckOptions = {
  traces: string[]
  rules?: string
  strict: boolean
  out?: string
  write: boolean
}

export type CheckResult = {
  stdout: string
  stderr: string
  code: 0 | 1 | 2
}

export function parseCheckArgs(argv: readonly string[]): CheckOptions {
  const options: CheckOptions = { traces: [], strict: false, write: true }

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string
    if (arg === '--strict') options.strict = true
    else if (arg === '--no-write') options.write = false
    else if (arg === '--rules' || arg === '-r') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('-')) throw new ConfigError('--rules needs a file path')
      options.rules = value
      index += 1
    } else if (arg === '--out' || arg === '-o') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('-')) throw new ConfigError('--out needs a directory path')
      options.out = value
      index += 1
    } else if (arg.startsWith('-')) throw new ConfigError(`unknown option ${arg}`)
    else options.traces.push(arg)
  }

  if (options.rules === undefined) throw new ConfigError('check needs --rules <file>')
  if (options.traces.length === 0) throw new ConfigError('check needs at least one trace file or directory')
  return options
}

/**
 * One failure per rule per trace, preferring the verdict that names its cause.
 *
 * A stream carries both the transition into failure and the terminal verdict `finish` emits, and reporting both would make a
 * reader think one property broke twice.
 */
function failing(verdicts: readonly VerdictEvent[], strict: boolean): VerdictEvent[] {
  const worst = new Map<string, VerdictEvent>()
  for (const verdict of verdicts) {
    if (verdict.status !== 'violated' && !(strict && verdict.status === 'unresolved')) continue
    const seen = worst.get(verdict.rule.id)
    if (seen === undefined || (seen.cause === undefined && verdict.cause !== undefined)) {
      worst.set(verdict.rule.id, verdict)
    }
  }
  return [...worst.values()]
}

/** One line a reader can act on: which rule, in which trace, at which event, and which subterm failed. */
function describeFailure(traceId: string, verdict: VerdictEvent): string {
  const position = verdict.cause === undefined ? `seq ${verdict.seq}` : `seq ${verdict.cause.event.seq}`
  const at =
    verdict.cause === undefined
      ? position
      : `${position} (${verdict.cause.event.kind}${verdict.cause.event.name === undefined ? '' : ` ${verdict.cause.event.name}`})`
  const because = verdict.cause === undefined ? '' : ` — ${verdict.cause.subformula}`
  return `  ${traceId}  ${verdict.rule.id}  ${verdict.status}  at ${at}${because}`
}

type Layout = {
  summaryPath: string
  /** Absolute destination of each trace's verdict stream, by trace id. */
  targets: ReadonlyMap<string, string>
  /** What the summary records for a trace, resolvable from wherever the summary itself lands. */
  reference(id: string): string
}

/**
 * Decides where every artifact goes before any of them is built.
 *
 * The summary points at the verdict streams, so the two have to be planned together: without `--out` each stream is written
 * beside its own trace while the summary lands beside the first, and a reader following a bare file name from there would miss
 * every trace that came from somewhere else.
 */
function planLayout(traces: readonly LoadedTraceFile[], out: string | undefined): Layout {
  const summaryDir = out === undefined ? resolve(dirname(traces[0]?.path ?? '.')) : resolve(out)
  const targets = new Map<string, string>()

  for (const trace of traces) {
    const directory = out === undefined ? resolve(dirname(trace.path)) : resolve(out)
    targets.set(trace.id, join(directory, `${trace.id}.verdicts.jsonl`))
  }

  return {
    summaryPath: join(summaryDir, 'summary.json'),
    targets,
    reference: (id) => {
      const target = targets.get(id)
      if (target === undefined) return `${id}.verdicts.jsonl`
      const from = relative(summaryDir, target)
      return toPosix(from === '' ? `${id}.verdicts.jsonl` : from)
    },
  }
}

function writeArtifacts(artifacts: Artifacts, layout: Layout): string[] {
  const written: string[] = []

  for (const [id, verdicts] of artifacts.verdicts) {
    const target = layout.targets.get(id) as string
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, toJsonl(verdicts))
    written.push(target)
  }

  mkdirSync(dirname(layout.summaryPath), { recursive: true })
  writeFileSync(layout.summaryPath, `${JSON.stringify(artifacts.summary, null, 2)}\n`)
  written.push(layout.summaryPath)

  return written
}

/**
 * Checks recorded traces against a rule set and writes the artifacts.
 *
 * Lenient by default: an obligation a killed run left open surfaces in the summary but does not fail the build, because a
 * canceled run is not evidence of a broken property. `--strict` promotes it. Lint warnings are printed and never affect the
 * exit code — a warning is advice, not a failure.
 */
export async function check(argv: readonly string[]): Promise<CheckResult> {
  let options: CheckOptions
  try {
    options = parseCheckArgs(argv)
  } catch (error) {
    return { stdout: '', stderr: `ltl check: ${(error as Error).message}\n`, code: 2 }
  }

  let spec
  let traces: LoadedTraceFile[]
  try {
    spec = await loadSpec(options.rules as string)
    traces = loadTraces(options.traces)
  } catch (error) {
    return { stdout: '', stderr: `ltl check: ${(error as Error).message}\n`, code: 2 }
  }

  if (traces.length === 0) {
    return { stdout: '', stderr: 'ltl check: no trace files matched\n', code: 2 }
  }

  const lines: string[] = []
  let warnings: readonly { path: string; message: string }[] = []
  try {
    warnings = createMonitor(spec).warnings
  } catch (error) {
    return { stdout: '', stderr: `ltl check: ${(error as Error).message}\n`, code: 2 }
  }

  const layout = planLayout(traces, options.out)

  let artifacts: Artifacts
  try {
    artifacts = buildArtifacts(spec, traces, { verdictPath: layout.reference })
  } catch (error) {
    return { stdout: '', stderr: `ltl check: ${(error as Error).message}\n`, code: 2 }
  }

  const failures: string[] = []
  for (const [id, verdicts] of artifacts.verdicts) {
    for (const verdict of failing(verdicts, options.strict)) failures.push(describeFailure(id, verdict))
  }

  // An empty recording emits no verdicts at all, so its unresolved cells never appear in a stream; under strict they still
  // have to fail, because a trace with nothing in it is not evidence that anything held.
  if (options.strict) {
    for (const trace of artifacts.summary.traces) {
      if (trace.events > 0) continue
      for (const rule of artifacts.summary.rules) {
        failures.push(`  ${trace.id}  ${rule.id}  unresolved — the trace is empty`)
      }
    }
  }

  const { counts } = artifacts.summary
  lines.push(
    `ltl check — ${traces.length} ${traces.length === 1 ? 'trace' : 'traces'}, ${artifacts.summary.rules.length} rules`,
    '',
  )

  if (failures.length > 0) {
    lines.push(...failures, '')
  }

  lines.push(
    `  ${counts.satisfied} satisfied · ${counts.violated} violated · ${counts.pending} pending · ${counts.unresolved} unresolved${
      options.strict ? '' : ' (unresolved does not fail; use --strict)'
    }`,
  )

  if (options.write) {
    let written: string[]
    try {
      written = writeArtifacts(artifacts, layout)
    } catch (error) {
      // A directory that cannot be written is something the user fixes, not a broken check: report it as configuration.
      return { stdout: '', stderr: `ltl check: cannot write artifacts: ${(error as Error).message}\n`, code: 2 }
    }
    lines.push(`  wrote ${written.length} ${written.length === 1 ? 'file' : 'files'}, including ${written.at(-1) ?? ''}`)
  }

  const stderr = warnings.map((warning) => `warning: ${warning.path}: ${warning.message}\n`).join('')

  return { stdout: `${lines.join('\n')}\n`, stderr, code: failures.length > 0 ? 1 : 0 }
}
