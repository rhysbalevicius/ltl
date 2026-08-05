import { checkTrace, subformulas } from '@rhysbalevicius/ltl-core'
import type { Formula, MonitorSpec, Rule, TraceEvent } from '@rhysbalevicius/ltl-core'

/** The step-control skeleton of a workflow: what the declaration says will run, and in what orders. */
export type Skeleton =
  | { kind: 'step'; id: string }
  | { kind: 'sequence'; nodes: readonly Skeleton[] }
  | { kind: 'parallel'; nodes: readonly Skeleton[] }
  | { kind: 'choice'; nodes: readonly Skeleton[] }
  | { kind: 'repeat'; node: Skeleton; min: number; max: number }

export type GraphSource = { readonly stepGraph?: readonly unknown[]; readonly id?: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function entryOf(entry: unknown): Skeleton | undefined {
  if (!isRecord(entry)) return undefined
  const type = entry['type']

  if (type === 'step') {
    const step = entry['step']
    const id = isRecord(step) ? step['id'] : undefined
    return typeof id === 'string' ? { kind: 'step', id } : undefined
  }

  // Agent, tool, and mapping entries name a step the engine builds at execution time; the id is all the declaration gives.
  if (type === 'agent' || type === 'tool' || type === 'mapping') {
    const id = entry['id']
    return typeof id === 'string' ? { kind: 'step', id } : undefined
  }

  if (type === 'parallel' || type === 'conditional') {
    const steps = entry['steps']
    if (!Array.isArray(steps)) return undefined
    const nodes = steps.map(entryOf).filter((node): node is Skeleton => node !== undefined)
    if (nodes.length === 0) return undefined
    return type === 'parallel' ? { kind: 'parallel', nodes } : { kind: 'choice', nodes }
  }

  if (type === 'loop' || type === 'foreach') {
    const node = entryOf(entry['step'])
    if (node === undefined) return undefined
    // A loop runs at least once and a foreach may run over an empty list; both are unrolled a bounded number of times.
    return { kind: 'repeat', node, min: type === 'loop' ? 1 : 0, max: 2 }
  }

  // Sleeps and waits pass time without producing a step, so they leave the skeleton unchanged.
  return undefined
}

/** Reads the declared graph, which is the part of a workflow that is known before anything runs. */
export function skeletonOf(workflow: GraphSource): Skeleton {
  const entries = Array.isArray(workflow.stepGraph) ? workflow.stepGraph : []
  const nodes = entries.map(entryOf).filter((node): node is Skeleton => node !== undefined)
  return { kind: 'sequence', nodes }
}

function interleavings(lists: readonly (readonly string[])[]): string[][] {
  if (lists.length === 0) return [[]]
  if (lists.length === 1) return [[...(lists[0] as readonly string[])]]

  const results: string[][] = []
  for (const [index, list] of lists.entries()) {
    if (list.length === 0) continue
    const rest = lists.map((other, position) => (position === index ? other.slice(1) : other))
    for (const tail of interleavings(rest)) results.push([list[0] as string, ...tail])
  }
  return results.length === 0 ? [[]] : results
}

function concat(prefixes: readonly (readonly string[])[], suffixes: readonly (readonly string[])[]): string[][] {
  return prefixes.flatMap((prefix) => suffixes.map((suffix) => [...prefix, ...suffix]))
}

/** Every order the declaration permits its steps to run in, bounded so an unrolled loop cannot run away. */
export function pathsOf(skeleton: Skeleton, limit = 512): string[][] {
  const paths = (node: Skeleton): string[][] => {
    switch (node.kind) {
      case 'step':
        return [[node.id]]
      case 'sequence':
        return node.nodes.reduce<string[][]>((acc, child) => concat(acc, paths(child)), [[]])
      case 'choice':
        return node.nodes.flatMap(paths)
      case 'parallel': {
        const branches = node.nodes.map(paths)
        const combinations = branches.reduce<string[][][]>(
          (acc, branch) => acc.flatMap((chosen) => branch.map((option) => [...chosen, option])),
          [[]],
        )
        return combinations.flatMap((chosen) => interleavings(chosen))
      }
      case 'repeat': {
        const inner = paths(node.node)
        const options: string[][] = []
        for (let count = node.min; count <= node.max; count += 1) {
          options.push(...Array.from({ length: count }).reduce<string[][]>((acc) => concat(acc, inner), [[]]))
        }
        return options
      }
    }
  }

  const all = paths(skeleton)
  const unique = new Map(all.map((path) => [path.join('>'), path]))
  return [...unique.values()].slice(0, limit)
}

/** The event kinds a declared graph determines. Anything else is a runtime choice this analysis does not see. */
const STATIC_KINDS: ReadonlySet<string> = new Set(['step.start', 'step.finish'])

function outOfScopeKind(formula: Formula): string | undefined {
  for (const node of subformulas(formula)) {
    if (node.kind !== 'atom') continue
    if (node.matcher === undefined) return 'a custom predicate'
    if (!STATIC_KINDS.has(node.matcher.kind)) return node.matcher.kind
  }
  return undefined
}

/** The trace one path through the declaration produces: each step starting and finishing, and then the run ending. */
export function traceOf(path: readonly string[], runId = 'path'): TraceEvent[] {
  const events: TraceEvent[] = []
  for (const id of path) {
    events.push({ runId, seq: events.length, ts: events.length, kind: 'step.start', name: id })
    events.push({ runId, seq: events.length, ts: events.length, kind: 'step.finish', name: id })
  }
  events.push({ runId, seq: events.length, ts: events.length, kind: 'run.finish', payload: { status: 'success' } })
  return events
}

export type VerifyFinding = {
  ruleId: string
  status: 'holds' | 'violated' | 'out-of-scope'
  message: string
  /** The order of steps that breaks the rule, when one does. */
  path?: readonly string[]
  events?: readonly TraceEvent[]
}

export type VerifyReport = {
  paths: number
  findings: readonly VerifyFinding[]
  /** True when path enumeration hit its cap, so "holds" means "holds on the paths that were checked". */
  truncated: boolean
}

/**
 * Checks a rule set against every order a workflow declaration permits.
 *
 * A declared graph is finite, so the honest way to verify against it is to walk it rather than encode it: each path becomes a
 * real trace and goes through the same engine a run would, which means a violation is reported with the step order that
 * produces it and no encoding stands between the claim and the evidence.
 *
 * The scope is stated rather than assumed. A declaration determines which steps run and in what order; it says nothing about
 * which tools an agent will choose or whether a human will be asked. A rule that mentions anything outside the step structure
 * is reported as out of scope instead of being silently marked clean.
 */
export function verifyWorkflow(spec: MonitorSpec, workflow: GraphSource, limit = 512): VerifyReport {
  const skeleton = skeletonOf(workflow)
  const paths = pathsOf(skeleton, limit)

  const findings: VerifyFinding[] = spec.rules.map((rule: Rule): VerifyFinding => {
    const outOfScope = outOfScopeKind(rule.formula)
    if (outOfScope !== undefined) {
      return {
        ruleId: rule.id,
        status: 'out-of-scope',
        message: `${rule.id} depends on ${outOfScope}, which a declaration does not determine; monitor it at run time`,
      }
    }

    const single: MonitorSpec = { rules: [{ ...rule, mode: 'observe' }] }
    for (const path of paths) {
      const events = traceOf(path)
      const terminal = new Map<string, string>()
      for (const verdict of checkTrace(single, events, 'completed')) terminal.set(verdict.rule.id, verdict.status)
      if (terminal.get(rule.id) === 'violated') {
        return {
          ruleId: rule.id,
          status: 'violated',
          message: `${rule.id} is broken by the step order ${path.join(' → ')}`,
          path,
          events,
        }
      }
    }

    return {
      ruleId: rule.id,
      status: 'holds',
      message: `${rule.id} holds on all ${paths.length} declared step orders`,
    }
  })

  return { paths: paths.length, findings, truncated: paths.length >= limit }
}
