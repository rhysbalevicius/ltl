import { describeFormula, renderFormula } from './describe.js'
import { ValidationError } from './errors.js'
import type { TraceEvent } from './event.js'
import type { Formula } from './formula.js'
import type { Prop } from './proposition.js'
import type { Leaning, VerdictStatus } from './verdict.js'
import { isPastDefinite, QUANTIFIER_MESSAGE } from './wellformed.js'

export type RunOutcome = 'completed' | 'canceled' | 'errored'

type ProgramNode =
  | { kind: 'atom'; prop: Prop }
  | { kind: 'not'; operand: number }
  | { kind: 'and'; operands: readonly number[] }
  | { kind: 'or'; operands: readonly number[] }
  | { kind: 'implies'; antecedent: number; consequent: number }
  | { kind: 'prev'; operand: number }
  | { kind: 'once'; operand: number }
  | { kind: 'historically'; operand: number }
  | { kind: 'since'; left: number; right: number }
  | { kind: 'next'; operand: number }
  | { kind: 'eventually'; operand: number; within: number }

export type Program = {
  readonly nodes: readonly ProgramNode[]
  readonly labels: readonly string[]
  /** Seed value each slot takes at the event before the first, so the recurrences start correctly. */
  readonly seeds: readonly boolean[]
  readonly pastDefinite: readonly boolean[]
  readonly bodyIndex: number
  readonly maxBound: number
  readonly source: Formula
  readonly text: string
}

type Residual =
  | { t: 'const'; value: boolean }
  | { t: 'until'; node: number; deadline: number }
  | { t: 'at'; node: number; tick: number }
  | { t: 'not'; part: Residual }
  | { t: 'and'; parts: readonly Residual[] }
  | { t: 'or'; parts: readonly Residual[] }

type Obligation = Readonly<{
  openedAt: number
  openedTick: number
  event: TraceEvent
  residual: Residual
  futureNodes: readonly number[]
  /** Tick by which every leaf in this residual has resolved; drives the viewer's countdown. */
  expiresAtTick: number
}>

export type AutomatonState = Readonly<{
  values: readonly boolean[]
  tick: number
  obligations: readonly Obligation[]
  violated: boolean
}>

export type AutomatonVerdict = {
  status: VerdictStatus
  leaning?: Leaning
  cause?: { event: TraceEvent; subformula: string }
}

const TRUE: Residual = { t: 'const', value: true }
const FALSE: Residual = { t: 'const', value: false }

function constant(value: boolean): Residual {
  return value ? TRUE : FALSE
}

function rNot(part: Residual): Residual {
  return part.t === 'const' ? constant(!part.value) : { t: 'not', part }
}

function rAnd(parts: readonly Residual[]): Residual {
  const kept: Residual[] = []
  for (const part of parts) {
    if (part.t === 'const') {
      if (!part.value) return FALSE
      continue
    }
    if (part.t === 'and') kept.push(...part.parts)
    else kept.push(part)
  }
  if (kept.length === 0) return TRUE
  return kept.length === 1 ? (kept[0] as Residual) : { t: 'and', parts: kept }
}

function rOr(parts: readonly Residual[]): Residual {
  const kept: Residual[] = []
  for (const part of parts) {
    if (part.t === 'const') {
      if (part.value) return TRUE
      continue
    }
    if (part.t === 'or') kept.push(...part.parts)
    else kept.push(part)
  }
  if (kept.length === 0) return FALSE
  return kept.length === 1 ? (kept[0] as Residual) : { t: 'or', parts: kept }
}

/**
 * Flattens a formula into an indexed program, children before parents.
 *
 * Leading `always` layers are peeled off: monitoring a safety property is exactly evaluating its body at every event, which is
 * why `always` is root-only.
 */
export function compileFormula(formula: Formula): Program {
  const nodes: ProgramNode[] = []
  const labels: string[] = []
  const seeds: boolean[] = []
  const pastDefinite: boolean[] = []
  let maxBound = 0

  // Labels come from the rendering of the whole rule, keyed by path, so a blamed subformula is a substring of the printed
  // property rather than a standalone rendering of it — the two differ wherever the printer adds parentheses for precedence.
  const rendered = renderFormula(formula)
  const byPath = new Map(rendered.spans.map((span) => [span.path, span.text]))

  const add = (node: ProgramNode, source: Formula, path: string): number => {
    nodes.push(node)
    labels.push(byPath.get(path) ?? describeFormula(source))
    seeds.push(node.kind === 'historically')
    pastDefinite.push(isPastDefinite(source))
    return nodes.length - 1
  }

  const walk = (source: Formula, path: string): number => {
    switch (source.kind) {
      case 'atom':
        return add({ kind: 'atom', prop: source.prop }, source, path)
      case 'not':
        return add({ kind: 'not', operand: walk(source.operand, `${path}.operand`) }, source, path)
      case 'and':
        return add(
          { kind: 'and', operands: source.operands.map((o, i) => walk(o, `${path}.operands[${i}]`)) },
          source,
          path,
        )
      case 'or':
        return add(
          { kind: 'or', operands: source.operands.map((o, i) => walk(o, `${path}.operands[${i}]`)) },
          source,
          path,
        )
      case 'implies':
        return add(
          {
            kind: 'implies',
            antecedent: walk(source.antecedent, `${path}.antecedent`),
            consequent: walk(source.consequent, `${path}.consequent`),
          },
          source,
          path,
        )
      case 'prev':
        return add({ kind: 'prev', operand: walk(source.operand, `${path}.operand`) }, source, path)
      case 'once':
        return add({ kind: 'once', operand: walk(source.operand, `${path}.operand`) }, source, path)
      case 'historically':
        return add({ kind: 'historically', operand: walk(source.operand, `${path}.operand`) }, source, path)
      case 'since':
        return add(
          { kind: 'since', left: walk(source.left, `${path}.left`), right: walk(source.right, `${path}.right`) },
          source,
          path,
        )
      case 'next':
        return add({ kind: 'next', operand: walk(source.operand, `${path}.operand`) }, source, path)
      case 'eventually':
        maxBound = Math.max(maxBound, source.within)
        return add(
          { kind: 'eventually', operand: walk(source.operand, `${path}.operand`), within: source.within },
          source,
          path,
        )
      case 'always':
        return walk(source.operand, `${path}.operand`)
      case 'quantified':
        // Unreachable through createMonitor, which rejects quantified rules; guards direct callers of the compiler.
        throw new ValidationError('formula', [{ path, message: QUANTIFIER_MESSAGE }])
    }
  }

  const bodyIndex = walk(formula, 'formula')

  return { nodes, labels, seeds, pastDefinite, bodyIndex, maxBound, source: formula, text: rendered.text }
}

export function initialState(program: Program): AutomatonState {
  return { values: program.seeds, tick: 0, obligations: [], violated: false }
}

/**
 * One pass of the past-time recurrence: every past-definite node's value at this event from its value at the previous one.
 *
 * A predicate that throws reads as "does not match" — the same answer a matcher gives a payload it cannot read — so a broken
 * custom predicate degrades its own proposition instead of crashing the run it was meant to guard. The throw is reported
 * through `onError` so telemetry can say the rule is broken rather than merely quiet.
 */
function recur(
  program: Program,
  previous: readonly boolean[],
  event: TraceEvent,
  tick: number,
  onError?: (error: unknown) => void,
): boolean[] {
  const current = new Array<boolean>(program.nodes.length).fill(false)

  for (let index = 0; index < program.nodes.length; index += 1) {
    if (!program.pastDefinite[index]) continue
    const node = program.nodes[index] as ProgramNode

    switch (node.kind) {
      case 'atom':
        try {
          current[index] = node.prop.predicate(event) === true
        } catch (error) {
          current[index] = false
          onError?.(error)
        }
        break
      case 'not':
        current[index] = current[node.operand] !== true
        break
      case 'and':
        current[index] = node.operands.every((operand) => current[operand] === true)
        break
      case 'or':
        current[index] = node.operands.some((operand) => current[operand] === true)
        break
      case 'implies':
        current[index] = current[node.antecedent] !== true || current[node.consequent] === true
        break
      case 'prev':
        current[index] = tick > 0 && (previous[node.operand] ?? false)
        break
      case 'once':
        current[index] = (current[node.operand] ?? false) || (previous[index] ?? false)
        break
      case 'historically':
        current[index] = (current[node.operand] ?? false) && (previous[index] ?? false)
        break
      case 'since':
        current[index] =
          (current[node.right] ?? false) || ((current[node.left] ?? false) && (previous[index] ?? false))
        break
      case 'next':
      case 'eventually':
        break
    }
  }

  return current
}

/** Builds the residual of a node at the current tick: definite subtrees fold to constants, future operators become leaves. */
function residualOf(program: Program, index: number, current: readonly boolean[], tick: number): Residual {
  if (program.pastDefinite[index]) return constant(current[index] ?? false)

  const node = program.nodes[index] as ProgramNode
  switch (node.kind) {
    case 'not':
      return rNot(residualOf(program, node.operand, current, tick))
    case 'and':
      return rAnd(node.operands.map((operand) => residualOf(program, operand, current, tick)))
    case 'or':
      return rOr(node.operands.map((operand) => residualOf(program, operand, current, tick)))
    case 'implies':
      return rOr([
        rNot(residualOf(program, node.antecedent, current, tick)),
        residualOf(program, node.consequent, current, tick),
      ])
    case 'eventually':
      return current[node.operand] === true
        ? TRUE
        : { t: 'until', node: index, deadline: tick + node.within }
    case 'next':
      return { t: 'at', node: index, tick: tick + 1 }
    default:
      return constant(current[index] ?? false)
  }
}

function refresh(program: Program, residual: Residual, current: readonly boolean[], tick: number): Residual {
  switch (residual.t) {
    case 'const':
      return residual
    case 'until': {
      const node = program.nodes[residual.node] as { kind: 'eventually'; operand: number }
      if (current[node.operand] === true) return TRUE
      return tick >= residual.deadline ? FALSE : residual
    }
    case 'at': {
      const node = program.nodes[residual.node] as { kind: 'next'; operand: number }
      if (tick < residual.tick) return residual
      return constant(tick === residual.tick && current[node.operand] === true)
    }
    case 'not':
      return rNot(refresh(program, residual.part, current, tick))
    case 'and':
      return rAnd(residual.parts.map((part) => refresh(program, part, current, tick)))
    case 'or':
      return rOr(residual.parts.map((part) => refresh(program, part, current, tick)))
  }
}

/** Value the residual would take if the run ended now, which is what `leaning` reports and what `finish` resolves to. */
function valueAtEnd(residual: Residual): boolean {
  switch (residual.t) {
    case 'const':
      return residual.value
    case 'until':
    case 'at':
      return false
    case 'not':
      return !valueAtEnd(residual.part)
    case 'and':
      return residual.parts.every(valueAtEnd)
    case 'or':
      return residual.parts.some(valueAtEnd)
  }
}

function futureNodesOf(residual: Residual, into: number[] = []): number[] {
  switch (residual.t) {
    case 'const':
      break
    case 'until':
    case 'at':
      into.push(residual.node)
      break
    case 'not':
      futureNodesOf(residual.part, into)
      break
    case 'and':
    case 'or':
      for (const part of residual.parts) futureNodesOf(part, into)
      break
  }
  return into
}

function expiryTick(residual: Residual, tick: number): number {
  switch (residual.t) {
    case 'const':
      return tick
    case 'until':
      return residual.deadline
    case 'at':
      return residual.tick
    case 'not':
      return expiryTick(residual.part, tick)
    case 'and':
    case 'or':
      return residual.parts.reduce((latest, part) => Math.max(latest, expiryTick(part, tick)), tick)
  }
}

/**
 * The definite value of a subterm at this tick, or undefined when it is still pending.
 *
 * The recurrence only fills slots for past-definite nodes, so a subterm containing a future operator has to be re-folded here
 * rather than read out of the value array, where it would look indistinguishable from false.
 */
function definiteValue(program: Program, index: number, current: readonly boolean[], tick: number): boolean | undefined {
  if (program.pastDefinite[index]) return current[index] === true
  const residual = residualOf(program, index, current, tick)
  return residual.t === 'const' ? residual.value : undefined
}

/** Narrows a false result to the smallest subterm that forces it, so the viewer can highlight the failing span. */
function blame(program: Program, index: number, current: readonly boolean[], tick: number): number {
  const node = program.nodes[index] as ProgramNode
  switch (node.kind) {
    case 'and': {
      const culprit = node.operands.find(
        (operand) => definiteValue(program, operand, current, tick) === false,
      )
      return culprit === undefined ? index : blame(program, culprit, current, tick)
    }
    case 'implies':
      return definiteValue(program, node.antecedent, current, tick) === true
        ? blame(program, node.consequent, current, tick)
        : index
    default:
      return index
  }
}

/** The leaf of a pending residual that resolves false at this tick, which is the obligation that actually expired. */
function failedLeaf(program: Program, residual: Residual, current: readonly boolean[], tick: number): number | undefined {
  switch (residual.t) {
    case 'const':
      return undefined
    case 'until': {
      const node = program.nodes[residual.node] as { kind: 'eventually'; operand: number }
      return current[node.operand] !== true && tick >= residual.deadline ? residual.node : undefined
    }
    case 'at': {
      const node = program.nodes[residual.node] as { kind: 'next'; operand: number }
      return tick >= residual.tick && current[node.operand] !== true ? residual.node : undefined
    }
    case 'not':
      return failedLeaf(program, residual.part, current, tick)
    case 'and':
    case 'or': {
      for (const part of residual.parts) {
        const found = failedLeaf(program, part, current, tick)
        if (found !== undefined) return found
      }
      return undefined
    }
  }
}

export type StepOutcome = {
  state: AutomatonState
  verdict: AutomatonVerdict
}

/**
 * Advances one event.
 *
 * A violation latches: the property is falsified, so open obligations are dropped and later events cannot change the outcome.
 * That keeps state constant after failure and makes the verdict stream one transition per property.
 */
export function stepAutomaton(
  program: Program,
  state: AutomatonState,
  event: TraceEvent,
  onError?: (error: unknown) => void,
): StepOutcome {
  if (state.violated) {
    return { state: { ...state, tick: state.tick + 1 }, verdict: { status: 'violated' } }
  }

  const tick = state.tick
  const current = recur(program, state.values, event, tick, onError)

  const kept: Obligation[] = []
  let cause: AutomatonVerdict['cause']

  for (const obligation of state.obligations) {
    const residual = refresh(program, obligation.residual, current, tick)
    if (residual.t === 'const') {
      if (residual.value) continue
      const failed = failedLeaf(program, obligation.residual, current, tick) ?? obligation.futureNodes[0]
      cause ??= {
        event: obligation.event,
        subformula: (failed === undefined ? undefined : program.labels[failed]) ?? program.text,
      }
      continue
    }
    kept.push({
      ...obligation,
      residual,
      futureNodes: futureNodesOf(residual),
      expiresAtTick: expiryTick(residual, tick),
    })
  }

  if (cause === undefined) {
    const body = residualOf(program, program.bodyIndex, current, tick)
    if (body.t === 'const') {
      if (!body.value) {
        cause = {
          event,
          subformula: program.labels[blame(program, program.bodyIndex, current, tick)] ?? program.text,
        }
      }
    } else {
      kept.push({
        openedAt: event.seq,
        openedTick: tick,
        event,
        residual: body,
        futureNodes: futureNodesOf(body),
        expiresAtTick: expiryTick(body, tick),
      })
    }
  }

  if (cause !== undefined) {
    return {
      state: { values: current, tick: tick + 1, obligations: [], violated: true },
      verdict: { status: 'violated', cause },
    }
  }

  const next: AutomatonState = { values: current, tick: tick + 1, obligations: kept, violated: false }
  if (kept.length === 0) return { state: next, verdict: { status: 'satisfied' } }

  return {
    state: next,
    verdict: {
      status: 'pending',
      leaning: kept.every((obligation) => valueAtEnd(obligation.residual)) ? 'satisfy' : 'violate',
    },
  }
}

/**
 * End-of-run resolution.
 *
 * A normally completed run turns an open obligation into a violation — the response really never came. A canceled or errored
 * run turns it into `unresolved` instead, so CI signal stays clean of noise from killed runs.
 */
export function resolveAutomaton(
  program: Program,
  state: AutomatonState,
  outcome: RunOutcome,
): AutomatonVerdict {
  if (state.violated) return { status: 'violated' }
  if (state.obligations.length === 0) return { status: 'satisfied' }

  const failing = state.obligations.filter((obligation) => !valueAtEnd(obligation.residual))
  if (failing.length === 0) return { status: 'satisfied' }

  if (outcome !== 'completed') return { status: 'unresolved' }

  const first = failing[0] as Obligation
  // `futureNodes` tracks the refreshed residual, so what is named here is a leaf still open at the end, not one long since met.
  const open = first.futureNodes[0] ?? program.bodyIndex
  return {
    status: 'violated',
    cause: { event: first.event, subformula: program.labels[open] ?? program.text },
  }
}

/** Test and telemetry hook for the state bound: slots are O(|subformulas|), open obligations are O(k). */
export function inspectAutomaton(state: AutomatonState): { slots: number; obligations: number } {
  return { slots: state.values.length, obligations: state.obligations.length }
}

/**
 * Evaluates a past-definite formula at every event of a trace.
 *
 * This is the recurrence on its own, without verdict latching — the shape docs and tests need to read an operator's value over
 * time, and what the static analyser will reuse to replay a witness.
 */
export function evaluatePast(formula: Formula, events: readonly TraceEvent[]): boolean[] {
  if (!isPastDefinite(formula)) {
    throw new ValidationError('formula', [
      { path: 'formula', message: 'evaluatePast requires a past-definite formula: it contains a future operator' },
    ])
  }

  const program = compileFormula(formula)
  const values: boolean[] = []
  let previous = program.seeds

  for (const [tick, event] of events.entries()) {
    const current = recur(program, previous, event, tick)
    values.push(current[program.bodyIndex] === true)
    previous = current
  }

  return values
}
