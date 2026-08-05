import { describe, expect, it } from 'vitest'
import { info } from '../src/index.js'

describe('analyze', () => {
  it('reports no commands while the analysis surface is unimplemented', () => {
    expect(info.formatVersion).toBe(1)
    expect(info.commands).toEqual([])
  })
})
