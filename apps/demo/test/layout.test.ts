import { describe, expect, it } from 'vitest'
import { COLUMN_GAP, extentOf, gridOf, pathFor, placementOf, routeFor, widthOf } from '../src/layout.js'
import type { DefinitionEdge, DefinitionNode } from '../src/scenario.js'
import { definition } from './fixtures.js'

const node = (id: string, column: number, row: number, kind: DefinitionNode['kind'] = 'step'): DefinitionNode => ({
  id,
  label: id,
  kind,
  column,
  row,
})

const edge = (from: string, to: string): DefinitionEdge => ({ from, to, kind: 'sequence' })

describe('columns are as wide as what they hold', () => {
  it('gives a decision column only the width a decision needs', () => {
    const graph = {
      ...definition('incident-response'),
      nodes: [node('a', 0, 0), node('d', 1, 0, 'decision'), node('b', 2, 0)],
      edges: [],
    }
    const grid = gridOf(graph)

    expect(grid.left.get(0)).toBe(0)
    expect(grid.left.get(1)).toBe(widthOf(node('a', 0, 0)) + COLUMN_GAP)
    expect(grid.left.get(2)).toBe(widthOf(node('a', 0, 0)) + widthOf(node('d', 0, 0, 'decision')) + COLUMN_GAP * 2)
  })

  it('centres a narrow node inside the lane its neighbours set', () => {
    const graph = { ...definition('incident-response'), nodes: [node('wide', 0, 0), node('thin', 0, 1, 'decision')], edges: [] }
    const grid = gridOf(graph)
    const wide = placementOf(node('wide', 0, 0), grid)
    const thin = placementOf(node('thin', 0, 1, 'decision'), grid)

    expect(wide.x + wide.width / 2).toBe(thin.x + thin.width / 2)
  })
})

describe('the extent the first view is fitted to', () => {
  it('covers every node of a real definition', () => {
    for (const id of ['incident-response', 'oncall-responder']) {
      const graph = definition(id)
      const grid = gridOf(graph)
      const extent = extentOf(graph)
      for (const candidate of graph.nodes) {
        const placement = placementOf(candidate, grid)
        expect(placement.x + placement.width).toBeLessThanOrEqual(extent.width)
        expect(placement.y + placement.height).toBeLessThanOrEqual(extent.height)
      }
    }
  })
})

describe('an edge leaves and arrives on the sides that say what it is', () => {
  it('runs left to right when it advances', () => {
    expect(routeFor(edge('a', 'b'), node('a', 0, 0), node('b', 1, 0))).toEqual({
      source: 'right',
      target: 'left',
      shape: 'forward',
    })
  })

  it('turns back when it returns to an earlier column', () => {
    expect(routeFor(edge('b', 'a'), node('b', 2, 0), node('a', 1, 0))).toEqual({
      source: 'left',
      target: 'right',
      shape: 'back',
    })
  })

  it('drops down a column when it stays in one', () => {
    expect(routeFor(edge('a', 'b'), node('a', 1, 0), node('b', 1, 3)).shape).toBe('vertical')
    expect(routeFor(edge('b', 'a'), node('b', 1, 3), node('a', 1, 0)).source).toBe('top')
  })

  it('arcs over the node when it returns to itself', () => {
    expect(routeFor(edge('a', 'a'), node('a', 1, 0), node('a', 1, 0)).shape).toBe('self')
  })
})

describe('every shape draws a path that starts and ends where it was asked to', () => {
  it.each(['forward', 'back', 'vertical', 'self'] as const)('%s', (shape) => {
    const drawn = pathFor(shape, 10, 20, 200, 60)
    expect(drawn.path.startsWith('M 10 20 ')).toBe(true)
    expect(drawn.path.endsWith(' 200 60')).toBe(true)
    expect(Number.isFinite(drawn.labelX) && Number.isFinite(drawn.labelY)).toBe(true)
  })

  it('lifts a self-loop above the node rather than through it', () => {
    const drawn = pathFor('self', 100, 50, 140, 50)
    expect(drawn.labelY).toBeLessThan(50)
  })
})
