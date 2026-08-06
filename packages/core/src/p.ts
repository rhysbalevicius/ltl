import type { TraceEvent, TraceEventKind } from './event.js'
import type { FieldMatcher, JsonValue, Matcher } from './matcher.js'
import type { Prop } from './proposition.js'
import { idOf } from './ref.js'
import type { Ref } from './ref.js'

export type PayloadMatchers = { readonly [field: string]: FieldMatcher }

function build(kind: TraceEventKind, name?: Ref, payload?: PayloadMatchers): Matcher {
  const matcher: Matcher = { kind }
  if (name !== undefined) matcher.name = idOf(name)
  if (payload !== undefined) matcher.payload = payload
  return matcher
}

/**
 * The proposition front door.
 *
 * The event builders return serializable matchers; the field builders return the payload vocabulary those matchers accept.
 * `P.custom` is the escape hatch: it returns a `Prop` directly, so it renders by name only and cannot ship as data.
 */
export const P = {
  event: (kind: TraceEventKind, name?: Ref, payload?: PayloadMatchers): Matcher =>
    build(kind, name, payload),

  toolCall: (name?: Ref, payload?: PayloadMatchers): Matcher => build('tool.call', name, payload),
  toolResult: (name?: Ref, payload?: PayloadMatchers): Matcher => build('tool.result', name, payload),
  stepStart: (name?: Ref, payload?: PayloadMatchers): Matcher => build('step.start', name, payload),
  stepFinish: (name?: Ref, payload?: PayloadMatchers): Matcher => build('step.finish', name, payload),
  runSuspend: (payload?: PayloadMatchers): Matcher => build('run.suspend', undefined, payload),
  runResume: (payload?: PayloadMatchers): Matcher => build('run.resume', undefined, payload),
  runFinish: (payload?: PayloadMatchers): Matcher => build('run.finish', undefined, payload),
  agentMessage: (payload?: PayloadMatchers): Matcher => build('agent.message', undefined, payload),

  /** Full TypeScript power at the cost of serializability — such a rule renders by `name` alone. */
  custom: (name: string, predicate: (e: TraceEvent) => boolean): Prop => ({ name, predicate }),

  eq: (value: JsonValue): FieldMatcher => ({ op: 'eq', value }),
  ne: (value: JsonValue): FieldMatcher => ({ op: 'ne', value }),
  gt: (value: number): FieldMatcher => ({ op: 'gt', value }),
  gte: (value: number): FieldMatcher => ({ op: 'gte', value }),
  lt: (value: number): FieldMatcher => ({ op: 'lt', value }),
  lte: (value: number): FieldMatcher => ({ op: 'lte', value }),
  oneOf: (values: readonly JsonValue[]): FieldMatcher => ({ op: 'oneOf', values }),
  matches: (pattern: string, flags?: string): FieldMatcher =>
    flags === undefined ? { op: 'matches', pattern } : { op: 'matches', pattern, flags },
  exists: (): FieldMatcher => ({ op: 'exists' }),
} as const
