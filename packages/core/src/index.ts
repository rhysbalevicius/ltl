export type { TraceEvent, TraceEventKind } from './event'
export type { Prop } from './proposition'
export type {
  Always,
  And,
  Atom,
  Eventually,
  Formula,
  FormulaKind,
  Historically,
  Implies,
  Next,
  Not,
  Once,
  Or,
  Prev,
  Since,
} from './formula'
export type { Rule } from './rule'
export type {
  Action,
  Leaning,
  VerdictCause,
  VerdictEvent,
  VerdictRuleRef,
  VerdictStatus,
} from './verdict'

/** Stamped into every verdict artifact so consumers can detect format drift (DESIGN §14). */
export const FORMAT_VERSION = 1
