import type { RuleManifestEntry } from './artifact.js'
import type { Definition } from './scenario.js'

type Json = Record<string, unknown>

type Matcher = { kind?: unknown; name?: unknown }

/** Every matcher a serialized formula mentions, wherever it sits in the tree. */
export function matchersOf(formula: unknown): Matcher[] {
  if (typeof formula !== 'object' || formula === null) return []
  const node = formula as Json
  if (node['kind'] === 'atom') {
    const matcher = node['matcher']
    return typeof matcher === 'object' && matcher !== null ? [matcher as Matcher] : []
  }
  return Object.values(node).flatMap((child) =>
    Array.isArray(child) ? child.flatMap((item) => matchersOf(item)) : matchersOf(child),
  )
}

const TOOL_KINDS = new Set(['tool.call', 'tool.result'])
const STEP_KINDS = new Set(['step.start', 'step.finish'])

/**
 * The nodes a rule is about.
 *
 * This is what lets a rule be read against the graph instead of against a time axis: hover a rule and the steps it constrains
 * light up, so "restartService requires a prior queryMetrics" is two boxes and the path between them rather than a sentence.
 * A matcher with no name constrains every event of its kind, which is a rule about the whole graph and is drawn that way.
 */
export function nodesNamedBy(definition: Definition, entry: RuleManifestEntry): Set<string> {
  const toolNodes = definition.nodes.filter((node) => node.toolId !== undefined)
  const stepNodes = definition.nodes.filter((node) => node.stepId !== undefined)
  const named = new Set<string>()

  // A native check carries no formula and counts every call, so it is about every tool the definition can reach.
  if (entry.formula === undefined) {
    for (const node of toolNodes) named.add(node.id)
    return named
  }

  for (const matcher of matchersOf(entry.formula)) {
    const kind = typeof matcher.kind === 'string' ? matcher.kind : undefined
    const name = typeof matcher.name === 'string' ? matcher.name : undefined

    if (kind !== undefined && TOOL_KINDS.has(kind)) {
      for (const node of toolNodes) {
        if (name === undefined || node.toolId === name) named.add(node.id)
      }
      continue
    }

    if (kind !== undefined && STEP_KINDS.has(kind)) {
      for (const node of stepNodes) {
        if (name === undefined || node.stepId === name) named.add(node.id)
      }
      continue
    }

    if (kind === 'run.suspend' || kind === 'run.resume') {
      if (definition.approval !== undefined) named.add(definition.approval)
      continue
    }

    if (kind === 'run.finish') {
      for (const node of definition.nodes) {
        if (node.kind === 'terminal') named.add(node.id)
      }
    }
  }

  return named
}
