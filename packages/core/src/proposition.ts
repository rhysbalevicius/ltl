import type { TraceEvent } from './event'

/** The only proposition form the engine sees. Matchers and the `P.custom` escape hatch both compile to this (DESIGN §6). */
export type Prop = {
  name: string
  predicate: (e: TraceEvent) => boolean
}
