import type { FieldMatcher, Formula, JsonValue, Matcher, TraceEvent } from '@rhysbalevicius/ltl-core'
import type { Alphabet, FieldAlphabet } from './alphabet.js'
import { ABSENT, alphabetOf, NUMERIC, OTHER, otherKind } from './alphabet.js'
import type { Assignment, Declarations, Term } from './ir.js'
import { and, bool, cmp, eq, FALSE, implies, not, or, TRUE } from './ir.js'

export type Encoding = {
  alphabet: Alphabet
  horizon: number
  declarations: Declarations
  /** Constraints every trace must obey, whatever the query — the shape of an event, rather than any rule. */
  wellFormed: readonly Term[]
  /** Whether a formula holds at a position, as the engine reads it. */
  at(formula: Formula, position: number): Term
  /** Whether a rule holds over the whole trace; every rule is read as `G(body)`, which is what the engine does. */
  holds(formula: Formula): Term
}

const kindVar = (i: number) => `k${i}`
const nameVar = (i: number) => `n${i}`
const symVar = (i: number, field: number) => `f${i}.${field}.sym`
const numVar = (i: number, field: number) => `f${i}.${field}.num`
const reVar = (i: number, field: number, pattern: number) => `f${i}.${field}.re${pattern}`
const propVar = (i: number, prop: number) => `p${i}.${prop}`

function indexOf(values: readonly string[], value: string): number {
  const found = values.indexOf(value)
  return found < 0 ? OTHER : found
}

function constantIndex(field: FieldAlphabet, value: JsonValue): number {
  const key = JSON.stringify(value)
  return field.constants.find((constant) => JSON.stringify(constant.value) === key)?.index ?? OTHER
}

/**
 * A field's value at one position, as an integer tag plus a number.
 *
 * The tag says what kind of thing is there: absent, a number, one of the constants this rule set compares against, or
 * something else entirely. That is exactly as much as any matcher can distinguish, so it is exactly what a witness needs to
 * carry — and it keeps equality an integer comparison rather than a theory of JSON.
 */
function fieldTerm(field: FieldAlphabet, fieldIndex: number, position: number, matcher: FieldMatcher): Term {
  const sym = symVar(position, fieldIndex)
  const num = numVar(position, fieldIndex)
  const present = not(eq(sym, ABSENT))
  const isNumber = eq(sym, NUMERIC)

  const equals = (value: JsonValue): Term => {
    if (typeof value === 'number') return and(isNumber, cmp(num, '>=', value), cmp(num, '<=', value))
    const index = constantIndex(field, value)
    return index === OTHER ? FALSE : eq(sym, index)
  }

  switch (matcher.op) {
    case 'exists':
      return present
    case 'eq':
      return equals(matcher.value)
    case 'ne':
      return and(present, not(equals(matcher.value)))
    case 'gt':
      return and(isNumber, cmp(num, '>', matcher.value))
    case 'gte':
      return and(isNumber, cmp(num, '>=', matcher.value))
    case 'lt':
      return and(isNumber, cmp(num, '<', matcher.value))
    case 'lte':
      return and(isNumber, cmp(num, '<=', matcher.value))
    case 'oneOf':
      return or(...matcher.values.map(equals))
    case 'matches': {
      // A regular expression is not translated. An opaque boolean can be true whenever a string is there, which makes the
      // analysis permissive rather than wrong: it may miss a conflict, and will never invent one.
      const index = field.patterns.indexOf(`${matcher.pattern} ${matcher.flags ?? ''}`)
      return index < 0 ? FALSE : bool(reVar(position, fieldIndex, index))
    }
  }
}

function matcherTerm(alphabet: Alphabet, matcher: Matcher, position: number): Term {
  const parts: Term[] = [eq(kindVar(position), indexOf(alphabet.kinds, matcher.kind))]
  if (matcher.name !== undefined) parts.push(eq(nameVar(position), indexOf(alphabet.names, matcher.name)))

  for (const [path, field] of Object.entries(matcher.payload ?? {})) {
    const fieldIndex = alphabet.fields.findIndex((candidate) => candidate.path === path)
    if (fieldIndex < 0) return FALSE
    parts.push(fieldTerm(alphabet.fields[fieldIndex] as FieldAlphabet, fieldIndex, position, field))
  }

  return and(...parts)
}

/**
 * Builds the constraint system for traces of a fixed length.
 *
 * The recurrence is the engine's own, written as constraints instead of folded: `once` latches, `historically` starts true and
 * latches off, `since` needs its right side to have fired, and a bounded `eventually` is a disjunction over the window. The
 * end of the trace is read as a completed run, so an obligation the trace never met is a violation rather than an open
 * question — which is the reading a rule set is written against.
 */
export function encode(alphabet: Alphabet, horizon: number): Encoding {
  const bools: string[] = []
  const ints: { id: string; lo: number; hi: number }[] = []
  const reals: string[] = []
  const wellFormed: Term[] = []

  for (let i = 0; i < horizon; i += 1) {
    ints.push({ id: kindVar(i), lo: OTHER, hi: Math.max(OTHER, alphabet.kinds.length - 1) })
    ints.push({ id: nameVar(i), lo: ABSENT, hi: Math.max(ABSENT, alphabet.names.length - 1) })

    for (const [fieldIndex, field] of alphabet.fields.entries()) {
      const sym = symVar(i, fieldIndex)
      ints.push({ id: sym, lo: NUMERIC, hi: Math.max(NUMERIC, field.constants.length - 1) })
      reals.push(numVar(i, fieldIndex))

      for (const [patternIndex] of field.patterns.entries()) {
        const id = reVar(i, fieldIndex, patternIndex)
        bools.push(id)
        // A regular expression only ever matches a string, so an opaque match still has to sit on one.
        const strings = field.constants.filter((constant) => constant.isString).map((constant) => eq(sym, constant.index))
        wellFormed.push(implies(bool(id), or(eq(sym, OTHER), ...strings)))
      }
    }

    for (const [propIndex] of alphabet.props.entries()) bools.push(propVar(i, propIndex))
  }

  const memo = new Map<string, Term>()

  const at = (formula: Formula, position: number): Term => {
    if (position < 0 || position >= horizon) return FALSE
    const key = `${position}|${JSON.stringify(formula, (field, value) => (field === 'prop' ? undefined : value))}|${
      formula.kind === 'atom' && formula.matcher === undefined ? formula.prop.name : ''
    }`
    const cached = memo.get(key)
    if (cached !== undefined) return cached

    const built = build(formula, position)
    memo.set(key, built)
    return built
  }

  const build = (formula: Formula, position: number): Term => {
    switch (formula.kind) {
      case 'atom': {
        if (formula.matcher !== undefined) return matcherTerm(alphabet, formula.matcher, position)
        const index = alphabet.props.indexOf(formula.prop.name)
        return index < 0 ? FALSE : bool(propVar(position, index))
      }
      case 'not':
        return not(at(formula.operand, position))
      case 'and':
        return and(...formula.operands.map((operand) => at(operand, position)))
      case 'or':
        return or(...formula.operands.map((operand) => at(operand, position)))
      case 'implies':
        return implies(at(formula.antecedent, position), at(formula.consequent, position))
      case 'always':
        // Root-only, and the engine reads every rule as holding at every event; a nested one is the same conjunction.
        return and(...Array.from({ length: horizon }, (_, i) => at(formula.operand, i)))
      case 'prev':
        return position === 0 ? FALSE : at(formula.operand, position - 1)
      case 'once':
        return or(...Array.from({ length: position + 1 }, (_, i) => at(formula.operand, i)))
      case 'historically':
        return and(...Array.from({ length: position + 1 }, (_, i) => at(formula.operand, i)))
      case 'since': {
        // `b` fired at some j ≤ i, and `a` has held at every position after it.
        const options: Term[] = []
        for (let j = position; j >= 0; j -= 1) {
          const held = Array.from({ length: position - j }, (_, offset) => at(formula.left, j + offset + 1))
          options.push(and(at(formula.right, j), ...held))
        }
        return or(...options)
      }
      case 'next':
        return at(formula.operand, position + 1)
      case 'eventually': {
        const last = Math.min(position + formula.within, horizon - 1)
        const window: Term[] = []
        for (let j = position; j <= last; j += 1) window.push(at(formula.operand, j))
        return or(...window)
      }
      case 'quantified':
        // Quantified rules never reach the trace encoder: verification dispatches them to the graph checker, and the
        // bounded-satisfiability analyses have no branching model to quantify over.
        throw new Error(
          'a quantified formula has no trace encoding — path quantifiers are checked against the workflow graph, not against event sequences',
        )
    }
  }

  const holds = (formula: Formula): Term => {
    const body = formula.kind === 'always' ? formula.operand : formula
    return and(...Array.from({ length: horizon }, (_, i) => at(body, i)))
  }

  return {
    alphabet,
    horizon,
    declarations: { bools, ints, reals },
    wellFormed,
    at,
    holds,
  }
}

/** How long a trace has to be before a rule set can say anything: long enough to open a window and let it expire. */
export function horizonFor(alphabet: Alphabet, requested?: number): number {
  if (requested !== undefined) return Math.max(1, requested)
  return Math.max(4, Math.min(24, alphabet.maxBound + 2))
}

export function encodeSpec(
  spec: Parameters<typeof alphabetOf>[0],
  requested?: number,
): Encoding {
  const alphabet = alphabetOf(spec)
  return encode(alphabet, horizonFor(alphabet, requested))
}

function valueOf(field: FieldAlphabet, sym: number, num: number): JsonValue | undefined {
  if (sym === ABSENT) return undefined
  if (sym === NUMERIC) return Number.isInteger(num) ? num : Number(num.toFixed(6))
  if (sym === OTHER) return '<other>'
  return field.constants.find((constant) => constant.index === sym)?.value ?? '<other>'
}

/**
 * Turns a model into a trace a person can read and the engine can replay.
 *
 * A decoded witness is never trusted on the strength of the encoding: the caller replays it through the monitor and keeps it
 * only if the engine agrees. That turns any mistake in this file into a refusal rather than a wrong answer.
 */
export function decode(encoding: Encoding, assignment: Assignment, runId = 'witness'): TraceEvent[] {
  const { alphabet, horizon } = encoding
  const other = otherKind(alphabet)

  return Array.from({ length: horizon }, (_, i): TraceEvent => {
    const kindIndex = assignment.ints.get(kindVar(i)) ?? OTHER
    const nameIndex = assignment.ints.get(nameVar(i)) ?? ABSENT
    const kind = (alphabet.kinds[kindIndex] ?? other) as TraceEvent['kind']

    const event: TraceEvent = { runId, seq: i, ts: i, kind }
    // Only a name this kind is ever given: a witness that names a lifecycle event is one no adapter would ever emit.
    const name = alphabet.names[nameIndex]
    if (name !== undefined && (alphabet.namesByKind.get(kind)?.has(name) ?? false)) event.name = name

    const payload: Record<string, JsonValue> = {}
    for (const [fieldIndex, field] of alphabet.fields.entries()) {
      const sym = assignment.ints.get(symVar(i, fieldIndex)) ?? ABSENT
      const num = assignment.reals.get(numVar(i, fieldIndex)) ?? 0
      const value = valueOf(field, sym, num)
      if (value !== undefined) assign(payload, field.path, value)
    }
    if (Object.keys(payload).length > 0) event.payload = payload

    return event
  })
}

/** Writes a dotted path into a payload, so a matcher on `a.b` decodes to a nested object rather than a key with a dot in it. */
function assign(payload: Record<string, JsonValue>, path: string, value: JsonValue): void {
  const segments = path.split('.')
  let current = payload
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment]
    if (typeof next !== 'object' || next === null || Array.isArray(next)) {
      const created: Record<string, JsonValue> = {}
      current[segment] = created
      current = created
    } else {
      current = next as Record<string, JsonValue>
    }
  }
  current[segments.at(-1) as string] = value
}

export { TRUE, FALSE }
