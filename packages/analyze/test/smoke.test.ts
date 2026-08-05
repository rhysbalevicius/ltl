import { describe, expect, it } from 'vitest'
import { info } from '../src/index'

describe('analyze', () => {
  it('reports no commands until M8', () => {
    expect(info.formatVersion).toBe(1)
    expect(info.commands).toEqual([])
  })
})
