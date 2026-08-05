import type { TraceEvent, TraceEventKind } from './event.js'
import type { ValidationIssue, ValidationReport, ValidationWarning } from './errors.js'
import { ValidationError } from './errors.js'
import type { Prop } from './proposition.js'

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue }

/** The payload-field vocabulary. Deliberately small: every operator here is total, pure, and trivially serializable. */
export type FieldMatcher =
  | { op: 'eq'; value: JsonValue }
  | { op: 'ne'; value: JsonValue }
  | { op: 'gt'; value: number }
  | { op: 'gte'; value: number }
  | { op: 'lt'; value: number }
  | { op: 'lte'; value: number }
  | { op: 'oneOf'; values: readonly JsonValue[] }
  | { op: 'matches'; pattern: string; flags?: string }
  | { op: 'exists' }

export type FieldMatcherOp = FieldMatcher['op']

/**
 * The serializable front door for propositions.
 *
 * `kind` is typed as `string` rather than `TraceEventKind` on purpose: a rule set authored against a newer adapter must still
 * load on an older engine, matching nothing rather than failing to parse — the forward-compatibility rule for the event model. The `P`
 * builders supply the typed path; parsing supplies the tolerant one, with a lint warning for kinds outside the current model.
 */
export type Matcher = {
  kind: string
  name?: string
  payload?: { readonly [field: string]: FieldMatcher }
}

export const TRACE_EVENT_KINDS: readonly TraceEventKind[] = [
  'tool.call',
  'tool.result',
  'step.start',
  'step.finish',
  'run.suspend',
  'run.resume',
  'run.finish',
  'agent.message',
]

const KIND_LABELS: Readonly<Record<TraceEventKind, string>> = {
  'tool.call': 'toolCall',
  'tool.result': 'toolResult',
  'step.start': 'stepStart',
  'step.finish': 'stepFinish',
  'run.suspend': 'runSuspend',
  'run.resume': 'runResume',
  'run.finish': 'runFinish',
  'agent.message': 'agentMessage',
}

const NUMERIC_OPS: ReadonlySet<string> = new Set(['gt', 'gte', 'lt', 'lte'])
const FIELD_OPS: ReadonlySet<string> = new Set([
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'oneOf',
  'matches',
  'exists',
])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true
  const type = typeof value
  if (type === 'string' || type === 'boolean') return true
  if (type === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJsonValue)
  if (isPlainObject(value)) return Object.values(value).every(isJsonValue)
  return false
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    return keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
  }
  return false
}

type FieldRead = { present: boolean; value: unknown }

const ABSENT: FieldRead = { present: false, value: undefined }

/** Walks a dot-separated path into an event payload. Never throws; a missing or non-object step reads as absent. */
function readField(payload: unknown, path: string): FieldRead {
  let current: unknown = payload
  for (const segment of path.split('.')) {
    if (current === null || typeof current !== 'object') return ABSENT
    if (!Object.hasOwn(current as object, segment)) return ABSENT
    current = (current as Record<string, unknown>)[segment]
  }
  return current === undefined ? ABSENT : { present: true, value: current }
}

function validateFieldMatcher(value: unknown, path: string, issues: ValidationIssue[]): void {
  if (!isPlainObject(value)) {
    issues.push({ path, message: 'expected a field matcher object such as { op: "gt", value: 1000 }' })
    return
  }

  const op = value['op']
  if (typeof op !== 'string') {
    issues.push({ path: `${path}.op`, message: 'expected a string operator' })
    return
  }
  if (!FIELD_OPS.has(op)) {
    issues.push({
      path: `${path}.op`,
      message: `unknown operator '${op}'; expected one of ${[...FIELD_OPS].join(', ')}`,
    })
    return
  }

  if (op === 'eq' || op === 'ne') {
    if (!Object.hasOwn(value, 'value')) {
      issues.push({ path: `${path}.value`, message: `operator '${op}' requires a value` })
    } else if (!isJsonValue(value['value'])) {
      issues.push({ path: `${path}.value`, message: 'expected a JSON value' })
    }
    return
  }

  if (NUMERIC_OPS.has(op)) {
    if (typeof value['value'] !== 'number' || !Number.isFinite(value['value'])) {
      issues.push({ path: `${path}.value`, message: `operator '${op}' requires a finite number` })
    }
    return
  }

  if (op === 'oneOf') {
    const values = value['values']
    if (!Array.isArray(values)) {
      issues.push({ path: `${path}.values`, message: "operator 'oneOf' requires an array of values" })
    } else if (values.length === 0) {
      issues.push({ path: `${path}.values`, message: "operator 'oneOf' requires at least one value" })
    } else if (!values.every(isJsonValue)) {
      issues.push({ path: `${path}.values`, message: 'expected an array of JSON values' })
    }
    return
  }

  if (op === 'matches') {
    const pattern = value['pattern']
    const flags = value['flags']
    if (typeof pattern !== 'string') {
      issues.push({ path: `${path}.pattern`, message: "operator 'matches' requires a string pattern" })
    }
    if (flags !== undefined && typeof flags !== 'string') {
      issues.push({ path: `${path}.flags`, message: 'expected a string of regular-expression flags' })
    } else if (typeof flags === 'string' && /[gy]/.test(flags)) {
      issues.push({
        path: `${path}.flags`,
        message:
          "the 'g' and 'y' flags make a pattern stateful between tests, so the same event would match and then not match; drop them",
      })
    }
    if (typeof pattern === 'string') {
      try {
        new RegExp(pattern, typeof flags === 'string' ? flags : undefined)
      } catch (error) {
        issues.push({
          path: `${path}.pattern`,
          message: `invalid regular expression: ${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
  }
}

/** Structural validation for a candidate matcher. Issues reject; warnings surface as lints and never block construction. */
export function validateMatcher(value: unknown, path = 'matcher'): ValidationReport {
  const issues: ValidationIssue[] = []
  const warnings: ValidationWarning[] = []

  if (!isPlainObject(value)) {
    return { issues: [{ path, message: 'expected a matcher object' }], warnings }
  }

  const kind = value['kind']
  if (typeof kind !== 'string' || kind === '') {
    issues.push({ path: `${path}.kind`, message: 'expected a non-empty event kind' })
  } else if (!(TRACE_EVENT_KINDS as readonly string[]).includes(kind)) {
    warnings.push({
      path: `${path}.kind`,
      code: 'unknown-event-kind',
      message: `'${kind}' is outside the current event model, so this proposition can never match; check for a typo or a newer adapter`,
    })
  }

  const name = value['name']
  if (name !== undefined && (typeof name !== 'string' || name === '')) {
    issues.push({ path: `${path}.name`, message: 'expected a non-empty tool or step name' })
  }

  const payload = value['payload']
  if (payload !== undefined) {
    if (!isPlainObject(payload)) {
      issues.push({ path: `${path}.payload`, message: 'expected an object of field matchers' })
    } else {
      for (const [field, fieldMatcher] of Object.entries(payload)) {
        if (field === '') {
          issues.push({ path: `${path}.payload`, message: 'field paths may not be empty' })
          continue
        }
        validateFieldMatcher(fieldMatcher, `${path}.payload.${field}`, issues)
      }
    }
  }

  for (const key of Object.keys(value)) {
    if (key !== 'kind' && key !== 'name' && key !== 'payload') {
      issues.push({ path: `${path}.${key}`, message: 'unknown matcher property' })
    }
  }

  return { issues, warnings }
}

export function isMatcher(value: unknown): value is Matcher {
  return validateMatcher(value).issues.length === 0
}

/** Validates and narrows arbitrary JSON to a `Matcher`, throwing `ValidationError` with every issue found. */
export function parseMatcher(value: unknown): Matcher {
  const { issues } = validateMatcher(value)
  if (issues.length > 0) throw new ValidationError('matcher', issues)

  const source = value as Matcher
  const matcher: Matcher = { kind: source.kind }
  if (source.name !== undefined) matcher.name = source.name
  if (source.payload !== undefined) {
    // A null prototype, so a field literally named `__proto__` becomes an own key rather than vanishing into the setter.
    const payload = Object.create(null) as Record<string, FieldMatcher>
    for (const [field, fieldMatcher] of Object.entries(source.payload)) {
      Object.defineProperty(payload, field, {
        value: normalizeFieldMatcher(fieldMatcher),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    matcher.payload = payload
  }
  return matcher
}

function normalizeFieldMatcher(fieldMatcher: FieldMatcher): FieldMatcher {
  if (fieldMatcher.op === 'matches') {
    return fieldMatcher.flags === undefined
      ? { op: 'matches', pattern: fieldMatcher.pattern }
      : { op: 'matches', pattern: fieldMatcher.pattern, flags: fieldMatcher.flags }
  }
  return fieldMatcher
}

function compileFieldMatcher(fieldMatcher: FieldMatcher): (read: FieldRead) => boolean {
  switch (fieldMatcher.op) {
    case 'exists':
      return (read) => read.present
    case 'eq':
      return (read) => read.present && deepEqual(read.value, fieldMatcher.value)
    case 'ne':
      return (read) => read.present && !deepEqual(read.value, fieldMatcher.value)
    case 'gt':
      return (read) => typeof read.value === 'number' && read.value > fieldMatcher.value
    case 'gte':
      return (read) => typeof read.value === 'number' && read.value >= fieldMatcher.value
    case 'lt':
      return (read) => typeof read.value === 'number' && read.value < fieldMatcher.value
    case 'lte':
      return (read) => typeof read.value === 'number' && read.value <= fieldMatcher.value
    case 'oneOf':
      return (read) => read.present && fieldMatcher.values.some((candidate) => deepEqual(read.value, candidate))
    case 'matches': {
      const regexp = new RegExp(fieldMatcher.pattern, fieldMatcher.flags)
      return (read) => typeof read.value === 'string' && regexp.test(read.value)
    }
  }
}

/** Renders a pattern the way a regular-expression literal would, so an embedded `/` cannot be misread as the closing delimiter. */
function regexSource(pattern: string, flags: string | undefined): string {
  try {
    return new RegExp(pattern, flags).source
  } catch {
    return pattern
  }
}

function renderFieldMatcher(field: string, fieldMatcher: FieldMatcher): string {
  switch (fieldMatcher.op) {
    case 'exists':
      return `${field} exists`
    case 'eq':
      return `${field} = ${JSON.stringify(fieldMatcher.value)}`
    case 'ne':
      return `${field} != ${JSON.stringify(fieldMatcher.value)}`
    case 'gt':
      return `${field} > ${fieldMatcher.value}`
    case 'gte':
      return `${field} >= ${fieldMatcher.value}`
    case 'lt':
      return `${field} < ${fieldMatcher.value}`
    case 'lte':
      return `${field} <= ${fieldMatcher.value}`
    case 'oneOf':
      return `${field} in ${JSON.stringify(fieldMatcher.values)}`
    case 'matches':
      return `${field} ~ /${regexSource(fieldMatcher.pattern, fieldMatcher.flags)}/${fieldMatcher.flags ?? ''}`
  }
}

/** Renders a matcher as the proposition name carried into verdicts, reports, and the pretty-printer. */
export function describeMatcher(matcher: Matcher): string {
  const label = KIND_LABELS[matcher.kind as TraceEventKind] ?? matcher.kind
  const args: string[] = []
  if (matcher.name !== undefined) args.push(matcher.name)
  for (const [field, fieldMatcher] of Object.entries(matcher.payload ?? {})) {
    args.push(renderFieldMatcher(field, fieldMatcher))
  }
  return args.length === 0 ? label : `${label}(${args.join(', ')})`
}

/**
 * Compiles a matcher into the named predicate the engine evaluates.
 *
 * The returned predicate is total: an event of an unrecognised kind, a missing payload, or a field of the wrong type all read
 * as "does not match" rather than throwing.
 */
export function compileMatcher(matcher: Matcher): Prop {
  const { issues } = validateMatcher(matcher)
  if (issues.length > 0) throw new ValidationError('matcher', issues)

  const fields = Object.entries(matcher.payload ?? {}).map(
    ([field, fieldMatcher]) => [field, compileFieldMatcher(fieldMatcher)] as const,
  )
  const { kind, name } = matcher

  return {
    name: describeMatcher(matcher),
    predicate: (event: TraceEvent) => {
      if (event.kind !== kind) return false
      if (name !== undefined && event.name !== name) return false
      for (const [field, test] of fields) {
        if (!test(readField(event.payload, field))) return false
      }
      return true
    },
  }
}

export function isProp(value: Matcher | Prop): value is Prop {
  return typeof (value as Prop).predicate === 'function'
}

/** Accepts either authoring form and yields the single shape the engine sees. */
export function toProp(source: Matcher | Prop): Prop {
  return isProp(source) ? source : compileMatcher(source)
}
