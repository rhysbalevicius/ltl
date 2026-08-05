import type { TraceEvent } from './event.js'

/** The only proposition form the engine sees. Matchers and the `P.custom` escape hatch both compile to this. */
export type Prop = {
  name: string
  predicate: (e: TraceEvent) => boolean
}
