import type { Definition, DefinitionEdge, DefinitionNode, NodeKind } from './scenario.js'

export const COLUMN_GAP = 54
export const ROW_PITCH = 70

const WIDTH: Readonly<Record<NodeKind, number>> = {
  entry: 112,
  step: 164,
  tool: 164,
  decision: 98,
  terminal: 112,
}

const HEIGHT: Readonly<Record<NodeKind, number>> = {
  entry: 36,
  step: 44,
  tool: 44,
  decision: 36,
  terminal: 36,
}

export const widthOf = (node: DefinitionNode): number => WIDTH[node.kind]
export const heightOf = (node: DefinitionNode): number => HEIGHT[node.kind]

export type Placement = { x: number; y: number; width: number; height: number }

export type Grid = {
  left: ReadonlyMap<number, number>
  /** How wide each column is, so a narrow node can be centred in the lane its neighbours set. */
  span: ReadonlyMap<number, number>
  width: number
}

/**
 * Column offsets, sized to what each column actually holds.
 *
 * A fixed pitch spends a full step's width on a column containing only a branch marker, and the whole graph shrinks to fit
 * the slack. Measuring the columns instead buys back that space, which is the difference between a workflow a reader can
 * read and one they have to zoom into.
 */
export function gridOf(definition: Definition): Grid {
  const widest = new Map<number, number>()
  for (const node of definition.nodes) {
    widest.set(node.column, Math.max(widest.get(node.column) ?? 0, widthOf(node)))
  }

  const left = new Map<number, number>()
  let offset = 0
  for (const column of [...widest.keys()].sort((a, b) => a - b)) {
    left.set(column, offset)
    offset += (widest.get(column) ?? 0) + COLUMN_GAP
  }
  return { left, span: widest, width: Math.max(0, offset - COLUMN_GAP) }
}

/**
 * Where a node sits, from the column and row its definition declares.
 *
 * The layout is authored rather than solved. A definition is written to be read, so the person who wrote it is the one who
 * knows which arm of a branch belongs above the spine; a solver would redraw the whole picture every time an edge was added,
 * and the graph would stop being something a reader can learn once.
 */
export function placementOf(node: DefinitionNode, grid: Grid): Placement {
  const width = widthOf(node)
  const height = heightOf(node)
  const column = grid.left.get(node.column) ?? 0
  const span = grid.span.get(node.column) ?? width
  return {
    x: column + (span - width) / 2,
    y: node.row * ROW_PITCH + (HEIGHT.step - height) / 2,
    width,
    height,
  }
}

export type Extent = { width: number; height: number }

/** The bounding box of the whole graph, which is what the first view is fitted to. */
export function extentOf(definition: Definition): Extent {
  const grid = gridOf(definition)
  let width = 0
  let height = 0
  for (const node of definition.nodes) {
    const placement = placementOf(node, grid)
    width = Math.max(width, placement.x + placement.width)
    height = Math.max(height, placement.y + placement.height)
  }
  return { width, height }
}

export type Side = 'left' | 'right' | 'top' | 'bottom'

export type EdgeShape = 'forward' | 'back' | 'vertical' | 'self'

export type Route = { source: Side; target: Side; shape: EdgeShape }

/**
 * Which sides of two nodes an edge leaves and arrives on.
 *
 * The shape carries the meaning the graph exists to show: a back edge is a loop, and it has to look like one rather than
 * like a forward edge drawn in reverse. Reading the direction off the declared grid rather than off pixel positions keeps
 * this a decision about the graph instead of a decision about the viewport.
 */
export function routeFor(edge: DefinitionEdge, from: DefinitionNode, to: DefinitionNode): Route {
  if (edge.from === edge.to) return { source: 'top', target: 'top', shape: 'self' }
  if (from.column < to.column) return { source: 'right', target: 'left', shape: 'forward' }
  if (from.column > to.column) return { source: 'left', target: 'right', shape: 'back' }
  return from.row < to.row
    ? { source: 'bottom', target: 'top', shape: 'vertical' }
    : { source: 'top', target: 'bottom', shape: 'vertical' }
}

export type Drawn = { path: string; labelX: number; labelY: number }

/** The arc a self-loop draws above its node. */
export function selfLoopPath(sourceX: number, sourceY: number, targetX: number, targetY: number): Drawn {
  const rise = 34
  const top = Math.min(sourceY, targetY)
  return {
    path: `M ${sourceX} ${sourceY} C ${sourceX - 18} ${top - rise}, ${targetX + 18} ${top - rise}, ${targetX} ${targetY}`,
    labelX: (sourceX + targetX) / 2,
    labelY: top - rise * 0.62,
  }
}

/** A back edge bows away from the spine so it cannot be mistaken for the forward edge running beside it. */
export function backEdgePath(sourceX: number, sourceY: number, targetX: number, targetY: number): Drawn {
  const bow = Math.max(46, Math.abs(sourceX - targetX) * 0.45)
  return {
    path: `M ${sourceX} ${sourceY} C ${sourceX - bow} ${sourceY}, ${targetX + bow} ${targetY}, ${targetX} ${targetY}`,
    labelX: (sourceX + targetX) / 2,
    labelY: (sourceY + targetY) / 2 - 10,
  }
}

/** A forward or vertical edge: a plain bezier, bent along the axis it travels. */
export function bezierPath(
  shape: EdgeShape,
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
): Drawn {
  if (shape === 'vertical') {
    const lift = Math.max(20, Math.abs(targetY - sourceY) * 0.4)
    return {
      path: `M ${sourceX} ${sourceY} C ${sourceX} ${sourceY + lift}, ${targetX} ${targetY - lift}, ${targetX} ${targetY}`,
      labelX: (sourceX + targetX) / 2,
      labelY: (sourceY + targetY) / 2,
    }
  }
  const reach = Math.max(24, Math.abs(targetX - sourceX) * 0.45)
  return {
    path: `M ${sourceX} ${sourceY} C ${sourceX + reach} ${sourceY}, ${targetX - reach} ${targetY}, ${targetX} ${targetY}`,
    labelX: (sourceX + targetX) / 2,
    labelY: (sourceY + targetY) / 2 - 9,
  }
}

export function pathFor(
  shape: EdgeShape,
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
): Drawn {
  if (shape === 'self') return selfLoopPath(sourceX, sourceY, targetX, targetY)
  if (shape === 'back') return backEdgePath(sourceX, sourceY, targetX, targetY)
  return bezierPath(shape, sourceX, sourceY, targetX, targetY)
}
