import { describeFormula, ValidationError } from '@rhysbalevicius/ltl-core'
import type { Formula, Matcher, NodeId, Rule, ValidationIssue, WorkflowGraph } from '@rhysbalevicius/ltl-core'

export const PAYLOAD_MATCHER_MESSAGE =
  'payload matchers cannot appear under path quantifiers — payloads do not exist statically; move this condition to a runtime rule'

export const CUSTOM_PREDICATE_MESSAGE =
  'custom predicates cannot appear under path quantifiers — a predicate is runtime code with no static meaning; use a structural matcher or move this condition to a runtime rule'

export function linearOperatorMessage(kind: string): string {
  return `the linear operator \`${kind}\` cannot appear in a quantified rule — the graph has no event order for it to fold over; quantify over state formulas built from propositions and boolean connectives`
}

/**
 * The internal checking basis: `{EX, EU, EG}` plus boolean structure, the adequate fragment every surface operator
 * normalizes into. Surface operators live in the AST for printing fidelity; nothing outside this module sees the basis.
 */
type Basis =
  | { t: 'true' }
  | { t: 'atom'; name: string; matcher: Matcher }
  | { t: 'not'; a: Basis }
  | { t: 'and'; xs: readonly Basis[] }
  | { t: 'or'; xs: readonly Basis[] }
  | { t: 'ex'; a: Basis }
  | { t: 'eu'; a: Basis; b: Basis }
  | { t: 'eg'; a: Basis }

const TRUE: Basis = { t: 'true' }

function not(a: Basis): Basis {
  return { t: 'not', a }
}

/**
 * Validates that a formula is a state formula the graph can interpret, and normalizes it to the basis.
 *
 * The static fragment sees step structure and step identities, never payloads and never runtime tool choices, so payload
 * matchers and custom predicates are refused with the errors the authoring docs promise, and linear temporal operators are
 * refused because a graph node has no event order to fold. The derivation table is the one definition site for every
 * surface operator's meaning.
 */
export function normalize(formula: Formula, path = 'formula'): Basis {
  const fail = (message: string): never => {
    throw new ValidationError('quantified rule', [{ path, message } satisfies ValidationIssue])
  }

  switch (formula.kind) {
    case 'atom': {
      if (formula.matcher === undefined) return fail(CUSTOM_PREDICATE_MESSAGE)
      if (formula.matcher.payload !== undefined && Object.keys(formula.matcher.payload).length > 0) {
        return fail(PAYLOAD_MATCHER_MESSAGE)
      }
      return { t: 'atom', name: formula.prop.name, matcher: formula.matcher }
    }
    case 'not':
      return not(normalize(formula.operand, `${path}.operand`))
    case 'and':
      return { t: 'and', xs: formula.operands.map((sub, index) => normalize(sub, `${path}.operands[${index}]`)) }
    case 'or':
      return { t: 'or', xs: formula.operands.map((sub, index) => normalize(sub, `${path}.operands[${index}]`)) }
    case 'implies':
      return {
        t: 'or',
        xs: [not(normalize(formula.antecedent, `${path}.antecedent`)), normalize(formula.consequent, `${path}.consequent`)],
      }
    case 'quantified': {
      if ('sub' in formula) {
        const sub = normalize(formula.sub, `${path}.sub`)
        switch (formula.op) {
          case 'EX':
            return { t: 'ex', a: sub }
          case 'EF':
            return { t: 'eu', a: TRUE, b: sub }
          case 'EG':
            return { t: 'eg', a: sub }
          case 'AX':
            return not({ t: 'ex', a: not(sub) })
          case 'AG':
            return not({ t: 'eu', a: TRUE, b: not(sub) })
          case 'AF':
            return not({ t: 'eg', a: not(sub) })
        }
      }
      const left = normalize(formula.left, `${path}.left`)
      const right = normalize(formula.right, `${path}.right`)
      if (formula.op === 'EU') return { t: 'eu', a: left, b: right }
      return {
        t: 'and',
        xs: [
          not({ t: 'eu', a: not(right), b: { t: 'and', xs: [not(left), not(right)] } }),
          not({ t: 'eg', a: not(right) }),
        ],
      }
    }
    default:
      return fail(linearOperatorMessage(formula.kind))
  }
}

/** Predecessor and successor adjacency in declaration order, so every fixpoint iterates the same way on every run. */
type Adjacency = {
  order: readonly NodeId[]
  successors: ReadonlyMap<NodeId, readonly NodeId[]>
  predecessors: ReadonlyMap<NodeId, readonly NodeId[]>
}

function adjacencyOf(graph: WorkflowGraph): Adjacency {
  const order = graph.nodes.map((node) => node.id)
  const successors = new Map<NodeId, NodeId[]>(order.map((id) => [id, []]))
  const predecessors = new Map<NodeId, NodeId[]>(order.map((id) => [id, []]))
  for (const edge of graph.edges) {
    successors.get(edge.from)?.push(edge.to)
    predecessors.get(edge.to)?.push(edge.from)
  }
  return { order, successors, predecessors }
}

/**
 * Labels the graph: which nodes each structural proposition holds at.
 *
 * A `step.start` or `step.finish` matcher labels the step nodes carrying its `stepId` — statically the two ends of a step
 * are the same node — and a matcher with no name labels every step node. Any other event kind has no static footprint, so
 * it labels the empty set, as does a step name the graph never mentions; both come back as warnings, because a proposition
 * that can never hold usually means a typo rather than an intention.
 */
export function labelGraph(
  graph: WorkflowGraph,
  atoms: readonly { name: string; matcher: Matcher }[],
): { labels: ReadonlyMap<string, ReadonlySet<NodeId>>; warnings: string[] } {
  const labels = new Map<string, ReadonlySet<NodeId>>()
  const warnings: string[] = []

  for (const atom of atoms) {
    if (labels.has(atom.name)) continue
    const structural = atom.matcher.kind === 'step.start' || atom.matcher.kind === 'step.finish'
    const set = new Set<NodeId>()
    if (structural) {
      for (const node of graph.nodes) {
        if (node.kind !== 'step') continue
        if (atom.matcher.name === undefined || node.stepId === atom.matcher.name) set.add(node.id)
      }
    }
    if (set.size === 0) {
      warnings.push(
        structural
          ? `'${atom.name}' names no step in the graph — the proposition can never hold; check for a typo`
          : `'${atom.name}' has no static footprint — only step structure exists in the graph, so it labels no node`,
      )
    }
    labels.set(atom.name, set)
  }

  return { labels, warnings }
}

function atomsOf(basis: Basis, into: { name: string; matcher: Matcher }[] = []): { name: string; matcher: Matcher }[] {
  switch (basis.t) {
    case 'true':
      break
    case 'atom':
      into.push({ name: basis.name, matcher: basis.matcher })
      break
    case 'not':
    case 'ex':
    case 'eg':
      atomsOf(basis.a, into)
      break
    case 'and':
    case 'or':
      for (const sub of basis.xs) atomsOf(sub, into)
      break
    case 'eu':
      atomsOf(basis.a, into)
      atomsOf(basis.b, into)
      break
  }
  return into
}

type SatContext = {
  adjacency: Adjacency
  labels: ReadonlyMap<string, ReadonlySet<NodeId>>
}

/**
 * The `EU` least fixpoint: backward reachability from the goal set through `from`-satisfying nodes.
 *
 * The worklist is a FIFO seeded in node order with predecessors taken in edge order, so both the satisfaction set and the
 * recorded justifying successors are identical on every run. The parent pointers point toward the goal; following them
 * from any reached node yields the reachability witness.
 */
function euFixpoint(
  from: ReadonlySet<NodeId>,
  goal: ReadonlySet<NodeId>,
  adjacency: Adjacency,
): { reached: Set<NodeId>; parents: Map<NodeId, NodeId> } {
  const reached = new Set<NodeId>(adjacency.order.filter((id) => goal.has(id)))
  const parents = new Map<NodeId, NodeId>()
  const queue = [...reached]
  while (queue.length > 0) {
    const current = queue.shift() as NodeId
    for (const previous of adjacency.predecessors.get(current) ?? []) {
      if (reached.has(previous) || !from.has(previous)) continue
      reached.add(previous)
      parents.set(previous, current)
      queue.push(previous)
    }
  }
  return { reached, parents }
}

/** Satisfaction sets by structural recursion — the whole checker. Linear in formula size times graph size. */
function sat(basis: Basis, context: SatContext): Set<NodeId> {
  const { adjacency } = context
  switch (basis.t) {
    case 'true':
      return new Set(adjacency.order)
    case 'atom':
      return new Set(context.labels.get(basis.name) ?? [])
    case 'not': {
      const inner = sat(basis.a, context)
      return new Set(adjacency.order.filter((id) => !inner.has(id)))
    }
    case 'and': {
      const sets = basis.xs.map((sub) => sat(sub, context))
      return new Set(adjacency.order.filter((id) => sets.every((set) => set.has(id))))
    }
    case 'or': {
      const sets = basis.xs.map((sub) => sat(sub, context))
      return new Set(adjacency.order.filter((id) => sets.some((set) => set.has(id))))
    }
    case 'ex': {
      const inner = sat(basis.a, context)
      return new Set(
        adjacency.order.filter((id) => (adjacency.successors.get(id) ?? []).some((next) => inner.has(next))),
      )
    }
    case 'eu': {
      const from = sat(basis.a, context)
      const goal = sat(basis.b, context)
      return euFixpoint(from, goal, adjacency).reached
    }
    case 'eg': {
      const kept = new Set(sat(basis.a, context))
      let changed = true
      while (changed) {
        changed = false
        for (const id of adjacency.order) {
          if (!kept.has(id)) continue
          const alive = (adjacency.successors.get(id) ?? []).some((next) => kept.has(next))
          if (!alive) {
            kept.delete(id)
            changed = true
          }
        }
      }
      return kept
    }
  }
}

export type Witness = { kind: 'path'; nodes: string[] } | { kind: 'lasso'; stem: string[]; cycle: string[] }

function resolveNode(graph: WorkflowGraph, id: NodeId): string {
  const node = graph.nodes.find((candidate) => candidate.id === id)
  return node?.kind === 'step' ? node.stepId : id
}

function resolvePath(graph: WorkflowGraph, ids: readonly NodeId[]): string[] {
  return ids.map((id) => resolveNode(graph, id))
}

/** The chain of justifying successors from `start` recorded by an EU fixpoint — the standard reachability witness. */
function chainFrom(start: NodeId, parents: ReadonlyMap<NodeId, NodeId>): NodeId[] {
  const nodes = [start]
  let current = start
  while (parents.has(current)) {
    current = parents.get(current) as NodeId
    nodes.push(current)
  }
  return nodes
}

/** A stem and cycle inside `within`, found by depth-first search with an on-stack marker — the `EG` lasso. */
function lassoFrom(start: NodeId, within: ReadonlySet<NodeId>, adjacency: Adjacency): Witness | undefined {
  const stack: NodeId[] = []
  const onStack = new Set<NodeId>()
  const visited = new Set<NodeId>()

  const walk = (id: NodeId): { stem: NodeId[]; cycle: NodeId[] } | undefined => {
    stack.push(id)
    onStack.add(id)
    visited.add(id)
    for (const next of adjacency.successors.get(id) ?? []) {
      if (!within.has(next)) continue
      if (onStack.has(next)) {
        const entry = stack.indexOf(next)
        return { stem: stack.slice(0, entry), cycle: stack.slice(entry) }
      }
      if (!visited.has(next)) {
        const found = walk(next)
        if (found !== undefined) return found
      }
    }
    stack.pop()
    onStack.delete(id)
    return undefined
  }

  const found = walk(start)
  return found === undefined ? undefined : { kind: 'lasso', stem: found.stem, cycle: found.cycle }
}

export type CtlResult = {
  ruleId: string
  formula: string
  quantification: 'universal' | 'existential'
  status: 'holds' | 'fails'
  witness?: Witness
  counterexample?: Witness
}

export type CtlReport = {
  graph: { nodes: number; edges: number; conventions: readonly string[] }
  results: CtlResult[]
}

function quantificationOf(formula: Formula): 'universal' | 'existential' {
  if (formula.kind === 'quantified') return formula.op.startsWith('A') ? 'universal' : 'existential'
  const queue: Formula[] = [formula]
  while (queue.length > 0) {
    const current = queue.shift() as Formula
    if (current.kind === 'quantified') return current.op.startsWith('A') ? 'universal' : 'existential'
    switch (current.kind) {
      case 'not':
        queue.push(current.operand)
        break
      case 'and':
      case 'or':
        queue.push(...current.operands)
        break
      case 'implies':
        queue.push(current.antecedent, current.consequent)
        break
      default:
        break
    }
  }
  return 'universal'
}

/** True when any existential quantifier appears anywhere — what the possibilistic labeling in reports keys on. */
export function containsExistential(formula: Formula): boolean {
  if (formula.kind === 'quantified') {
    if (formula.op.startsWith('E')) return true
    return 'sub' in formula
      ? containsExistential(formula.sub)
      : containsExistential(formula.left) || containsExistential(formula.right)
  }
  switch (formula.kind) {
    case 'atom':
      return false
    case 'not':
    case 'always':
    case 'prev':
    case 'once':
    case 'historically':
    case 'next':
    case 'eventually':
      return containsExistential(formula.operand)
    case 'and':
    case 'or':
      return formula.operands.some(containsExistential)
    case 'implies':
      return containsExistential(formula.antecedent) || containsExistential(formula.consequent)
    case 'since':
      return containsExistential(formula.left) || containsExistential(formula.right)
  }
}

/**
 * The witness or counterexample the top-level operator's shape calls for.
 *
 * Every holding existential claim and every failing universal one resolves to a concrete path or lasso through the dual:
 * a failing `AG f` is a held `EF !f`, whose reachability chain is the counterexample; a failing `AF f` is a held `EG !f`,
 * whose lasso shows the run that never gets there. Formulas whose root is not a quantifier get a verdict without a path —
 * the artifact duty covers the quantifier-rooted shapes the presets produce.
 */
function pathArtifact(
  formula: Formula,
  holds: boolean,
  graph: WorkflowGraph,
  context: SatContext,
): { witness?: Witness; counterexample?: Witness } {
  if (formula.kind !== 'quantified') return {}
  const { adjacency } = context
  const initial = graph.initial

  const euWitness = (a: Basis, b: Basis): Witness | undefined => {
    const { reached, parents } = euFixpoint(sat(a, context), sat(b, context), adjacency)
    if (!reached.has(initial)) return undefined
    return { kind: 'path', nodes: resolvePath(graph, chainFrom(initial, parents)) }
  }

  const egWitness = (a: Basis): Witness | undefined => {
    const within = sat({ t: 'eg', a }, context)
    if (!within.has(initial)) return undefined
    const lasso = lassoFrom(initial, within, adjacency)
    if (lasso === undefined || lasso.kind !== 'lasso') return undefined
    return { kind: 'lasso', stem: resolvePath(graph, lasso.stem), cycle: resolvePath(graph, lasso.cycle) }
  }

  const stepWitness = (target: Basis): Witness | undefined => {
    const inner = sat(target, context)
    const next = (adjacency.successors.get(initial) ?? []).find((candidate) => inner.has(candidate))
    return next === undefined ? undefined : { kind: 'path', nodes: resolvePath(graph, [initial, next]) }
  }

  if ('sub' in formula) {
    const sub = normalize(formula.sub)
    switch (formula.op) {
      case 'EF':
        return holds ? { witness: euWitness(TRUE, sub) } : {}
      case 'EX':
        return holds ? { witness: stepWitness(sub) } : {}
      case 'EG':
        return holds ? { witness: egWitness(sub) } : {}
      case 'AG':
        return holds ? {} : { counterexample: euWitness(TRUE, not(sub)) }
      case 'AF':
        return holds ? {} : { counterexample: egWitness(not(sub)) }
      case 'AX':
        return holds ? {} : { counterexample: stepWitness(not(sub)) }
    }
  }

  const left = normalize(formula.left)
  const right = normalize(formula.right)
  if (formula.op === 'EU') return holds ? { witness: euWitness(left, right) } : {}
  if (holds) return {}
  const escaped = euWitness(not(right), { t: 'and', xs: [not(left), not(right)] })
  return { counterexample: escaped ?? egWitness(not(right)) }
}

/**
 * Checks quantified rules against a workflow graph — explicit-state, no solver, deterministic.
 *
 * A rule holds iff the initial node is in its satisfaction set. Universal verdicts are sound over the extracted model;
 * existential verdicts are possibilistic, because the graph over-approximates behavior — every edge is treated as takeable,
 * though runtime conditions may never enable some. The report labels each result so a reader knows which claim they hold.
 */
export function checkCtl(
  rules: readonly Rule[],
  graph: WorkflowGraph,
): { report: CtlReport; warnings: string[] } {
  const adjacency = adjacencyOf(graph)
  const results: CtlResult[] = []
  const warnings: string[] = []

  for (const rule of rules) {
    const basis = normalize(rule.formula)
    const { labels, warnings: labelWarnings } = labelGraph(graph, atomsOf(basis))
    warnings.push(...labelWarnings.map((warning) => `${rule.id}: ${warning}`))

    const context: SatContext = { adjacency, labels }
    const holds = sat(basis, context).has(graph.initial)
    const artifact = pathArtifact(rule.formula, holds, graph, context)

    results.push({
      ruleId: rule.id,
      formula: describeFormula(rule.formula),
      quantification: quantificationOf(rule.formula),
      status: holds ? 'holds' : 'fails',
      ...artifact,
    })
  }

  return {
    report: {
      graph: { nodes: graph.nodes.length, edges: graph.edges.length, conventions: graph.conventions },
      results,
    },
    warnings,
  }
}
