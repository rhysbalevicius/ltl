export type { TraceEvent, TraceEventKind } from './event.js'
export type { Prop } from './proposition.js'
export type {
  ValidationIssue,
  ValidationReport,
  ValidationWarning,
} from './errors.js'
export { ValidationError } from './errors.js'
export type { FieldMatcher, FieldMatcherOp, JsonValue, Matcher } from './matcher.js'
export {
  compileMatcher,
  describeMatcher,
  isMatcher,
  isProp,
  parseMatcher,
  toProp,
  TRACE_EVENT_KINDS,
  validateMatcher,
} from './matcher.js'
export type { PayloadMatchers } from './p.js'
export { P } from './p.js'
export type {
  Always,
  And,
  Atom,
  CtlBinaryOp,
  CtlOp,
  CtlUnaryOp,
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
  Quantified,
  Since,
} from './formula.js'
export { CTL } from './ctl.js'
export type { ReachabilityOptions, StepRef } from './reachability.js'
export { Reachability } from './reachability.js'
export type { GraphDescription, GraphEdge, GraphNode, NodeId, WorkflowGraph } from './graph.js'
export { graphFromDescription, TERMINAL_SELF_LOOP, withTerminalSelfLoops } from './graph.js'
export type { AutomatonState, AutomatonVerdict, Program, RunOutcome, StepOutcome } from './automaton.js'
export {
  compileFormula,
  evaluatePast,
  initialState,
  inspectAutomaton,
  resolveAutomaton,
  stepAutomaton,
} from './automaton.js'
export type { FormulaSpan, RenderedFormula } from './describe.js'
export type {
  CallBudgetOptions,
  Check,
  CheckOptions,
  DuplicateCallOptions,
  LoopOptions,
} from './check.js'
export { callSignature, Checks } from './check.js'
export { describeFormula, renderFormula } from './describe.js'
export type { Monitor, MonitorSpec, MonitorState, PropertyState, Transition } from './monitor.js'
export { checkTrace, createMonitor } from './monitor.js'
export type { EventuallyOptions, FormulaInput } from './ltl.js'
export { LTL } from './ltl.js'
export {
  BOOLEAN_KINDS,
  containsAlways,
  containsQuantifier,
  CTL_BINARY_OPS,
  CTL_UNARY_OPS,
  EXTREME_BOUND_THRESHOLD,
  firstFutureKind,
  FORMULA_KINDS,
  FUTURE_KINDS,
  isPastDefinite,
  lintRules,
  PAST_KINDS,
  QUANTIFIER_MESSAGE,
  subformulas,
  validateFormula,
  validateRules,
} from './wellformed.js'
export type { AbsenceOptions, PatternScope, ResponseOptions } from './patterns.js'
export { DEFAULT_WITHIN, Patterns } from './patterns.js'
export type { AtomJson, FormulaJson } from './schema.js'
export { formulaSchema, formulaToJSON, fullFormulaSchema, parseFormula } from './schema.js'
export type { PresetOptions, RespondWithinOptions, ToolRef } from './presets.js'
export { Presets } from './presets.js'
export type { Available, NamedSubjects, NameSource } from './names.js'
export { lintNames } from './names.js'
export type { Identified, Ref } from './ref.js'
export { idOf, isIdentified } from './ref.js'
export type { Rule } from './rule.js'
export type {
  Action,
  Leaning,
  VerdictCause,
  VerdictEvent,
  VerdictRuleRef,
  VerdictStatus,
} from './verdict.js'

/** Stamped into every verdict artifact so consumers can detect format drift. */
export const FORMAT_VERSION = 1
