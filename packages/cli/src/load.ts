import { readdirSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Checks, parseFormula } from '@rhysbalevicius/ltl-core'
import type { Check, MonitorSpec, Rule, TraceEvent } from '@rhysbalevicius/ltl-core'
import type { LoadedTrace } from './artifacts.js'

/** Raised for anything a user can fix by changing an argument or a file; the caller turns it into a usage exit. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

const MODULE_EXTENSIONS = new Set(['.ts', '.mts', '.js', '.mjs', '.cjs'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkFrom(value: unknown, index: number): Check {
  if (!isRecord(value)) throw new ConfigError(`checks[${index}] must be an object`)
  const kind = value['kind']
  const options = { ...value } as Record<string, unknown>
  delete options['kind']

  if (kind === 'loop') return Checks.loop(options as unknown as Parameters<typeof Checks.loop>[0])
  if (kind === 'duplicateCall') {
    return Checks.duplicateCall(options as unknown as Parameters<typeof Checks.duplicateCall>[0])
  }
  if (kind === 'callBudget') {
    return Checks.callBudget(options as unknown as Parameters<typeof Checks.callBudget>[0])
  }
  throw new ConfigError(
    `checks[${index}].kind must be one of loop, duplicateCall, callBudget; got ${JSON.stringify(kind)}`,
  )
}

function specFromJson(value: unknown, path: string): MonitorSpec {
  if (!isRecord(value)) throw new ConfigError(`${path} must contain an object with a rules array`)
  const rules = value['rules']
  if (!Array.isArray(rules)) throw new ConfigError(`${path} must contain a rules array`)

  const parsed: Rule[] = rules.map((rule, index) => {
    if (!isRecord(rule)) throw new ConfigError(`rules[${index}] must be an object`)
    const built: Rule = {
      id: String(rule['id'] ?? ''),
      description: String(rule['description'] ?? ''),
      formula: parseFormula(rule['formula'], `rules[${index}].formula`),
    }
    const mode = rule['mode']
    return mode === undefined ? built : { ...built, mode: mode as Rule['mode'] }
  })

  const rawChecks = value['checks']
  const spec: MonitorSpec = { rules: parsed }
  if (Array.isArray(rawChecks)) spec.checks = rawChecks.map(checkFrom)
  const onViolation = value['onViolation']
  if (typeof onViolation === 'string') spec.onViolation = onViolation as MonitorSpec['onViolation']
  return spec
}

function specFromModule(namespace: Record<string, unknown>, path: string): MonitorSpec {
  const source = Array.isArray(namespace['rules'])
    ? namespace
    : isRecord(namespace['default'])
      ? (namespace['default'] as Record<string, unknown>)
      : namespace

  const rules = source['rules']
  if (!Array.isArray(rules)) {
    throw new ConfigError(`${path} must export a \`rules\` array, or a default export containing one`)
  }

  const spec: MonitorSpec = { rules: rules as Rule[] }
  if (Array.isArray(source['checks'])) spec.checks = source['checks'] as Check[]
  if (typeof source['onViolation'] === 'string') {
    spec.onViolation = source['onViolation'] as MonitorSpec['onViolation']
  }
  if (source['enforce'] === true) spec.enforce = true
  return spec
}

/**
 * Loads a rule set from a module or a JSON document.
 *
 * A module gets the full authoring surface including custom predicates; JSON gets the serializable subset, parsed through the
 * same combinators so it meets identical structural rules. TypeScript is imported directly, which the runtime handles natively
 * on current versions.
 */
export async function loadSpec(path: string): Promise<MonitorSpec> {
  const full = resolve(path)
  let stats
  try {
    stats = statSync(full)
  } catch {
    throw new ConfigError(`cannot read rules at ${path}`)
  }
  if (!stats.isFile()) throw new ConfigError(`rules must be a file, but ${path} is a directory`)

  const extension = extname(full)

  if (extension === '.json') {
    try {
      return specFromJson(JSON.parse(readFileSync(full, 'utf8')), path)
    } catch (error) {
      if (error instanceof ConfigError) throw error
      throw new ConfigError(`${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  if (!MODULE_EXTENSIONS.has(extension)) {
    throw new ConfigError(
      `rules must be a .ts, .js, .mjs, .cjs or .json file; got ${extension === '' ? path : extension}`,
    )
  }

  try {
    const namespace = (await import(pathToFileURL(full).href)) as Record<string, unknown>
    return specFromModule(namespace, path)
  } catch (error) {
    if (error instanceof ConfigError) throw error
    throw new ConfigError(`${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function isTraceFile(name: string): boolean {
  return name.endsWith('.jsonl') && !name.endsWith('.verdicts.jsonl')
}

function collect(path: string, into: string[]): void {
  const full = resolve(path)
  let stats
  try {
    stats = statSync(full)
  } catch {
    throw new ConfigError(`cannot read trace at ${path}`)
  }

  if (stats.isFile()) {
    into.push(full)
    return
  }

  for (const entry of readdirSync(full, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (entry.isDirectory()) collect(join(full, entry.name), into)
    else if (isTraceFile(entry.name)) into.push(join(full, entry.name))
  }
}

function traceIdOf(path: string): string {
  const name = path.split('/').pop() ?? path
  return name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : name
}

export type LoadedTraceFile = LoadedTrace & { path: string }

/** Expands files and directories into traces, skipping the verdict streams a previous run wrote alongside them. */
export function loadTraces(paths: readonly string[]): LoadedTraceFile[] {
  const files: string[] = []
  for (const path of paths) collect(path, files)

  return files.map((path) => {
    const events: TraceEvent[] = []
    const text = readFileSync(path, 'utf8')
    for (const [index, line] of text.split('\n').entries()) {
      if (line.trim() === '') continue
      try {
        events.push(JSON.parse(line) as TraceEvent)
      } catch {
        throw new ConfigError(`${path}:${index + 1} is not valid JSON`)
      }
    }
    return { id: traceIdOf(path), path, events }
  })
}
