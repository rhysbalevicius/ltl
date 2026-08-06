import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Checks, parseFormula } from '@rhysbalevicius/ltl-core'
import type { Action, Check, MonitorSpec, Rule, TraceEvent } from '@rhysbalevicius/ltl-core'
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

const ACTIONS: readonly Action[] = ['observe', 'deny', 'suspend', 'abort']

function actionAt(value: unknown, path: string): Action {
  if (typeof value === 'string' && (ACTIONS as readonly string[]).includes(value)) return value as Action
  throw new ConfigError(`${path} must be one of ${ACTIONS.join(', ')}; got ${JSON.stringify(value)}`)
}

function stringAt(value: unknown, path: string): string {
  if (typeof value !== 'string' || value === '') throw new ConfigError(`${path} must be a non-empty string`)
  return value
}

function positiveIntegerAt(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new ConfigError(`${path} must be a positive integer; got ${JSON.stringify(value)}`)
  }
  return value
}

/** The one numeric field each check family takes, and the JSON key it arrives under. */
const CHECK_BOUNDS = { loop: 'n', duplicateCall: 'window', callBudget: 'max' } as const

type CheckKind = keyof typeof CHECK_BOUNDS

function checkFrom(value: unknown, index: number): Check {
  const path = `checks[${index}]`
  if (!isRecord(value)) throw new ConfigError(`${path} must be an object`)

  const kind = value['kind']
  if (typeof kind !== 'string' || !(kind in CHECK_BOUNDS)) {
    throw new ConfigError(
      `${path}.kind must be one of ${Object.keys(CHECK_BOUNDS).join(', ')}; got ${JSON.stringify(kind)}`,
    )
  }

  const bound = CHECK_BOUNDS[kind as CheckKind]
  const options: Record<string, unknown> = { [bound]: positiveIntegerAt(value[bound], `${path}.${bound}`) }
  if (value['tool'] !== undefined) options['tool'] = stringAt(value['tool'], `${path}.tool`)
  if (value['id'] !== undefined) options['id'] = stringAt(value['id'], `${path}.id`)
  if (value['description'] !== undefined) {
    options['description'] = stringAt(value['description'], `${path}.description`)
  }
  if (value['mode'] !== undefined) options['mode'] = actionAt(value['mode'], `${path}.mode`)

  if (kind === 'loop') return Checks.loop(options as unknown as Parameters<typeof Checks.loop>[0])
  if (kind === 'duplicateCall') {
    return Checks.duplicateCall(options as unknown as Parameters<typeof Checks.duplicateCall>[0])
  }
  return Checks.callBudget(options as unknown as Parameters<typeof Checks.callBudget>[0])
}

function specFromJson(value: unknown, path: string): MonitorSpec {
  if (!isRecord(value)) throw new ConfigError(`${path} must contain an object with a rules array`)
  const rules = value['rules']
  if (!Array.isArray(rules)) throw new ConfigError(`${path} must contain a rules array`)

  const parsed: Rule[] = rules.map((rule, index) => {
    if (!isRecord(rule)) throw new ConfigError(`rules[${index}] must be an object`)
    const built: Rule = {
      id: stringAt(rule['id'], `rules[${index}].id`),
      description: stringAt(rule['description'], `rules[${index}].description`),
      formula: parseFormula(rule['formula'], `rules[${index}].formula`),
    }
    const mode = rule['mode']
    return mode === undefined ? built : { ...built, mode: actionAt(mode, `rules[${index}].mode`) }
  })

  const rawChecks = value['checks']
  const spec: MonitorSpec = { rules: parsed }
  if (Array.isArray(rawChecks)) spec.checks = rawChecks.map(checkFrom)
  if (value['onViolation'] !== undefined) spec.onViolation = actionAt(value['onViolation'], `${path}: onViolation`)
  if (value['enforce'] !== undefined) {
    if (typeof value['enforce'] !== 'boolean') throw new ConfigError(`${path}: enforce must be a boolean`)
    spec.enforce = value['enforce']
  }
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

/**
 * Walks a path into trace files, following symlinks.
 *
 * A directory reached through a link is still a directory a user meant to include, so entries are resolved rather than
 * classified by their link status. Real paths already visited are skipped, which is what stops a link pointing at an ancestor
 * from recursing forever.
 */
function collect(path: string, into: string[], seen: Set<string>): void {
  const full = resolve(path)
  let real: string
  let stats
  try {
    real = realpathSync(full)
    stats = statSync(full)
  } catch {
    throw new ConfigError(`cannot read trace at ${path}`)
  }

  if (stats.isFile()) {
    if (!seen.has(real)) {
      seen.add(real)
      into.push(full)
    }
    return
  }

  if (seen.has(real)) return
  seen.add(real)

  for (const entry of readdirSync(full, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const child = join(full, entry.name)
    if (entry.isDirectory()) {
      collect(child, into, seen)
    } else if (entry.isSymbolicLink()) {
      let target
      try {
        target = statSync(child)
      } catch {
        // A link with nothing on the other end is not a trace, and refusing the whole run over it would be unhelpful.
        continue
      }
      if (target.isDirectory()) collect(child, into, seen)
      else if (isTraceFile(entry.name)) collect(child, into, seen)
    } else if (isTraceFile(entry.name)) {
      collect(child, into, seen)
    }
  }
}

function traceIdOf(path: string): string {
  const name = basename(path)
  return name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : name
}

/** Progressively longer tails of a path, so a colliding name can be qualified by where it came from. */
function qualifiers(path: string): string[] {
  const parts: string[] = []
  let name = traceIdOf(path)
  let directory = dirname(path)
  const ids = [name]

  for (let depth = 0; depth < 4; depth += 1) {
    const parent = basename(directory)
    if (parent === '' || directory === dirname(directory)) break
    parts.unshift(parent)
    name = `${parts.join('-')}-${traceIdOf(path)}`
    ids.push(name)
    directory = dirname(directory)
  }
  return ids
}

/**
 * Names each trace uniquely.
 *
 * The id keys the verdict map and names the verdict file, so two traces called `run.jsonl` in different directories must not
 * share one — the second would otherwise overwrite the first and its failures would never be reported. Names stay short until
 * they have to grow: only a colliding group is qualified by its directory, and only as far as it takes.
 */
function assignIds(paths: readonly string[]): string[] {
  const options = paths.map(qualifiers)
  const ids = options.map((candidates) => candidates[0] as string)

  for (let depth = 1; depth < 5; depth += 1) {
    const counts = new Map<string, number>()
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1)
    if ([...counts.values()].every((count) => count === 1)) break

    for (const [index, id] of ids.entries()) {
      if ((counts.get(id) ?? 0) < 2) continue
      ids[index] = (options[index] as string[])[depth] ?? id
    }
  }

  const used = new Set<string>()
  return ids.map((id) => {
    if (!used.has(id)) {
      used.add(id)
      return id
    }
    let suffix = 2
    while (used.has(`${id}-${suffix}`)) suffix += 1
    used.add(`${id}-${suffix}`)
    return `${id}-${suffix}`
  })
}

export type LoadedTraceFile = LoadedTrace & { path: string }

/** Expands files and directories into traces, skipping the verdict streams a previous run wrote alongside them. */
export function loadTraces(paths: readonly string[]): LoadedTraceFile[] {
  const files: string[] = []
  const seen = new Set<string>()
  for (const path of paths) collect(path, files, seen)
  const ids = assignIds(files)

  return files.map((path, index) => {
    const events: TraceEvent[] = []
    const text = readFileSync(path, 'utf8')
    const lines = text
      .split('\n')
      .map((content, line) => [line, content] as const)
      .filter(([, content]) => content.trim() !== '')
    for (const [position, [line, content]] of lines.entries()) {
      try {
        events.push(JSON.parse(content) as TraceEvent)
      } catch {
        // A run killed mid-append leaves half an object on the final line; the prefix above it is exactly the evidence the
        // trace exists to preserve, so the tail is dropped the same way the adapter's own reader drops it. A bad line
        // anywhere earlier is real corruption and still refuses the file.
        if (position < lines.length - 1) throw new ConfigError(`${path}:${line + 1} is not valid JSON`)
      }
    }
    return { id: ids[index] as string, path, events }
  })
}

/** Exported for the path arithmetic the artifact writer does; `sep` differs by platform and the summary always uses `/`. */
export function toPosix(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/')
}
