import { describe, expect, it } from 'vitest'
import { FORMAT_VERSION } from '../src/index'

describe('mastra adapter', () => {
  it('resolves the core workspace link', () => {
    expect(FORMAT_VERSION).toBe(1)
  })
})
