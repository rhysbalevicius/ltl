import { writeFileSync } from 'node:fs'
import { describeFormula } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec, TraceEvent } from '@rhysbalevicius/ltl-core'
import type { CheckResult } from './check.js'
import { ConfigError, loadSpec } from './load.js'

const ANALYZE = '@rhysbalevicius/ltl-analyze'

export type AnalyzeOptions = {
  command: 'vacuity' | 'consistency' | 'verify' | 'witness'
  rules: string
  /** The workflow module `verify` reads its declared graph from. */
  workflow?: string
  /** The rule `witness` is asked about. */
  rule?: string
  horizon?: number
  /** Where to write a synthesized trace, when one is produced. */
  out?: string
}

const COMMANDS = ['vacuity', 'consistency', 'verify', 'witness'] as const

export function parseAnalyzeArgs(argv: readonly string[]): AnalyzeOptions {
  const [command, ...rest] = argv
  if (command === undefined || !(COMMANDS as readonly string[]).includes(command)) {
    throw new ConfigError(`analyze needs one of ${COMMANDS.join(', ')}; got ${command ?? 'nothing'}`)
  }

  const positional: string[] = []
  const options: Partial<AnalyzeOptions> = {}

  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string
    const takes = (name: string): string => {
      const value = rest[index + 1]
      if (value === undefined || value.startsWith('-')) throw new ConfigError(`${name} needs a value`)
      index += 1
      return value
    }

    if (arg === '--rules' || arg === '-r') options.rules = takes(arg)
    else if (arg === '--workflow' || arg === '-w') options.workflow = takes(arg)
    else if (arg === '--rule') options.rule = takes(arg)
    else if (arg === '--out' || arg === '-o') options.out = takes(arg)
    else if (arg === '--horizon') {
      const value = Number(takes(arg))
      if (!Number.isInteger(value) || value < 1) throw new ConfigError('--horizon needs a positive integer')
      options.horizon = value
    } else if (arg.startsWith('-')) throw new ConfigError(`unknown option ${arg}`)
    else positional.push(arg)
  }

  // Positional arguments fill whatever the flags left open, so `--rules r.ts SEC-01` reads the same as `r.ts SEC-01`.
  const remaining = [...positional]
  const rules = options.rules ?? remaining.shift()
  if (rules === undefined) throw new ConfigError(`analyze ${command} needs a rules file`)

  const workflow = command === 'verify' ? (options.workflow ?? remaining.shift()) : options.workflow
  if (command === 'verify' && workflow === undefined) {
    throw new ConfigError('analyze verify needs a module exporting a workflow')
  }

  const rule = command === 'witness' ? (options.rule ?? remaining.shift()) : options.rule
  if (command === 'witness' && rule === undefined) {
    throw new ConfigError('analyze witness needs the id of the rule to break')
  }
  if (remaining.length > 0) throw new ConfigError(`analyze ${command} does not take ${remaining[0] as string}`)

  return {
    command: command as AnalyzeOptions['command'],
    rules,
    ...(workflow === undefined ? {} : { workflow }),
    ...(rule === undefined ? {} : { rule }),
    ...(options.horizon === undefined ? {} : { horizon: options.horizon }),
    ...(options.out === undefined ? {} : { out: options.out }),
  }
}

type Witness = { events: readonly TraceEvent[]; horizon: number }

/**
 * The slice of the analysis package this binary calls.
 *
 * Written out rather than imported: the CLI must not depend on the analysis package even for its types, or the dependency
 * that makes the solver optional stops being optional. What the two share is this contract, and the capability probe the
 * package exports lets a mismatch be reported rather than crashed on.
 */
type AnalyzeModule = {
  info: { formatVersion: number; commands: readonly string[] }
  vacuity(
    spec: MonitorSpec,
    options?: { horizon?: number },
  ): Promise<{
    horizon: number
    findings: readonly { ruleId: string; code: string; message: string }[]
    undecided: readonly { ruleId: string; question: string; reason: string }[]
  }>
  consistency(
    spec: MonitorSpec,
    options?: { horizon?: number },
  ): Promise<{
    horizon: number
    consistent: boolean
    witness?: Witness
    conflict?: readonly string[]
    undecided?: string
  }>
  witness(spec: MonitorSpec, ruleId: string, options?: { horizon?: number }): Promise<{ witness?: Witness; reason?: string }>
  verify(
    spec: MonitorSpec,
    workflow: { stepGraph?: readonly unknown[]; id?: string },
  ): {
    paths: number
    truncated: boolean
    findings: readonly { ruleId: string; status: string; message: string }[]
  }
}

/**
 * Reaches the analysis package only when an analysis is asked for.
 *
 * The static-analysis package carries a solver, so it is optional by design and never imported by anything on the runtime
 * path. A binary without it should say so in a sentence rather than fail to resolve a module.
 */
async function loadAnalyze(): Promise<AnalyzeModule> {
  try {
    return (await import(ANALYZE)) as AnalyzeModule
  } catch (error) {
    throw new ConfigError(
      `${ANALYZE} is not installed, so \`ltl analyze\` is unavailable. Install it to run the analyses. ` +
        `(${error instanceof Error ? error.message : String(error)})`,
    )
  }
}

/** A workflow module is loaded for its declared graph alone; anything exporting one will do. */
async function loadWorkflow(path: string): Promise<{ stepGraph?: readonly unknown[]; id?: string }> {
  const { pathToFileURL } = await import('node:url')
  const { resolve } = await import('node:path')
  let namespace: Record<string, unknown>
  try {
    namespace = (await import(pathToFileURL(resolve(path)).href)) as Record<string, unknown>
  } catch (error) {
    throw new ConfigError(`${path}: ${error instanceof Error ? error.message : String(error)}`)
  }

  const candidates = [namespace['workflow'], namespace['default'], ...Object.values(namespace)]
  const found = candidates.find(
    (value) => typeof value === 'object' && value !== null && Array.isArray((value as { stepGraph?: unknown }).stepGraph),
  )
  if (found === undefined) throw new ConfigError(`${path} exports no workflow with a step graph`)
  return found as { stepGraph?: readonly unknown[]; id?: string }
}

function traceLines(events: readonly TraceEvent[]): string[] {
  return events.map(
    (event) =>
      `    ${String(event.seq).padStart(3)}  ${event.kind}${event.name === undefined ? '' : ` ${event.name}`}` +
      `${event.payload === undefined ? '' : ` ${JSON.stringify(event.payload)}`}`,
  )
}

function writeTrace(events: readonly TraceEvent[], path: string): string {
  writeFileSync(path, `${events.map((event) => JSON.stringify(event)).join('\n')}\n`)
  return path
}

/**
 * Static analysis over a rule set: what passes for the wrong reasons, what cannot hold together, and what a declaration
 * already guarantees.
 *
 * Every finding is a reason to change a rule rather than a reason to fail a build, so the exit code is 1 only when something
 * was actually found and 2 when the request could not be answered.
 */
export async function analyze(argv: readonly string[]): Promise<CheckResult> {
  let options: AnalyzeOptions
  try {
    options = parseAnalyzeArgs(argv)
  } catch (error) {
    return { stdout: '', stderr: `ltl analyze: ${(error as Error).message}\n`, code: 2 }
  }

  let spec: MonitorSpec
  let ltl: AnalyzeModule
  try {
    spec = await loadSpec(options.rules)
    ltl = await loadAnalyze()
  } catch (error) {
    return { stdout: '', stderr: `ltl analyze: ${(error as Error).message}\n`, code: 2 }
  }

  const lines: string[] = []
  const run = options.horizon === undefined ? {} : { horizon: options.horizon }

  try {
    if (options.command === 'vacuity') {
      const report = await ltl.vacuity(spec, run)
      lines.push(`ltl analyze vacuity — ${spec.rules.length} rules over ${report.horizon} events`, '')
      for (const finding of report.findings) lines.push(`  ${finding.code.padEnd(15)} ${finding.message}`)
      for (const entry of report.undecided) {
        lines.push(`  undecided       ${entry.ruleId}: ${entry.question} — ${entry.reason}`)
      }
      if (report.findings.length === 0) lines.push('  every rule can fire and can fail')
      return done(lines, report.findings.length > 0)
    }

    if (options.command === 'consistency') {
      const report = await ltl.consistency(spec, run)
      lines.push(`ltl analyze consistency — ${spec.rules.length} rules over ${report.horizon} events`, '')

      if (report.undecided !== undefined) {
        lines.push(`  undecided: ${report.undecided}`)
        return done(lines, false)
      }
      if (!report.consistent) {
        lines.push(`  these rules cannot hold together: ${(report.conflict ?? []).join(', ')}`)
        for (const id of report.conflict ?? []) {
          const rule = spec.rules.find((candidate) => candidate.id === id)
          if (rule !== undefined) lines.push(`    ${id.padEnd(12)} ${describeFormula(rule.formula)}`)
        }
        return done(lines, true)
      }

      lines.push('  every rule can hold at once; a trace that does:')
      lines.push(...traceLines(report.witness?.events ?? []))
      if (options.out !== undefined && report.witness !== undefined) {
        lines.push('', `  wrote ${writeTrace(report.witness.events, options.out)}`)
      }
      return done(lines, false)
    }

    if (options.command === 'witness') {
      const report = await ltl.witness(spec, options.rule as string, run)
      lines.push(`ltl analyze witness — ${options.rule}`, '')

      if (report.witness === undefined) {
        lines.push(`  ${report.reason ?? 'no witness'}`)
        return done(lines, false)
      }
      lines.push(`  ${report.witness.horizon} events break ${options.rule} while every other rule holds:`)
      lines.push(...traceLines(report.witness.events))
      if (options.out !== undefined) lines.push('', `  wrote ${writeTrace(report.witness.events, options.out)}`)
      return done(lines, false)
    }

    const workflow = await loadWorkflow(options.workflow as string)
    const report = ltl.verify(spec, workflow)
    lines.push(
      `ltl analyze verify — ${spec.rules.length} rules over ${report.paths} declared step ${
        report.paths === 1 ? 'order' : 'orders'
      }${report.truncated ? ' (enumeration was capped)' : ''}`,
      '',
    )
    for (const finding of report.findings) lines.push(`  ${finding.status.padEnd(12)} ${finding.message}`)
    return done(lines, report.findings.some((finding) => finding.status === 'violated'))
  } catch (error) {
    return { stdout: '', stderr: `ltl analyze: ${(error as Error).message}\n`, code: 2 }
  }
}

function done(lines: readonly string[], found: boolean): CheckResult {
  return { stdout: `${lines.join('\n')}\n`, stderr: '', code: found ? 1 : 0 }
}
