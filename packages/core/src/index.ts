export type { TraceEvent, TraceEventKind } from './event'
export type { Prop } from './proposition'
export type {
  ValidationIssue,
  ValidationReport,
  ValidationWarning,
} from './errors'
export { ValidationError } from './errors'
export type { FieldMatcher, FieldMatcherOp, JsonValue, Matcher } from './matcher'
export {
  compileMatcher,
  describeMatcher,
  isMatcher,
  isProp,
  parseMatcher,
  toProp,
  TRACE_EVENT_KINDS,
  validateMatcher,
} from './matcher'
export type { PayloadMatchers } from './p'
export { P } from './p'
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
export type { AutomatonState, AutomatonVerdict, Program, RunOutcome, StepOutcome } from './automaton'
export {
  compileFormula,
  evaluatePast,
  initialState,
  inspectAutomaton,
  resolveAutomaton,
  stepAutomaton,
} from './automaton'
export type { FormulaSpan, RenderedFormula } from './describe'
export type {
  CallBudgetOptions,
  Check,
  CheckOptions,
  DuplicateCallOptions,
  LoopOptions,
} from './check'
export { callSignature, Checks } from './check'
export { describeFormula, renderFormula } from './describe'
export type { Monitor, MonitorSpec, MonitorState, PropertyState, Transition } from './monitor'
export { checkTrace, createMonitor } from './monitor'
export type { EventuallyOptions, FormulaInput } from './ltl'
export { LTL } from './ltl'
export {
  BOOLEAN_KINDS,
  containsAlways,
  EXTREME_BOUND_THRESHOLD,
  firstFutureKind,
  FORMULA_KINDS,
  FUTURE_KINDS,
  isPastDefinite,
  lintRules,
  PAST_KINDS,
  subformulas,
  validateFormula,
  validateRules,
} from './wellformed'
export type { AbsenceOptions, PatternScope, ResponseOptions } from './patterns'
export { DEFAULT_WITHIN, Patterns } from './patterns'
export type { AtomJson, FormulaJson } from './schema'
export { formulaSchema, formulaToJSON, parseFormula } from './schema'
export type { PresetOptions, RespondWithinOptions, ToolRef } from './presets'
export { Presets } from './presets'
export type { Rule } from './rule'
export type {
  Action,
  Leaning,
  VerdictCause,
  VerdictEvent,
  VerdictRuleRef,
  VerdictStatus,
} from './verdict'

/** Stamped into every verdict artifact so consumers can detect format drift. */
export const FORMAT_VERSION = 1
