import { describe, expect, it } from 'vitest'
import { FORMAT_VERSION } from '../src/index.js'

describe('core', () => {
  it('exports the artifact format version', () => {
    expect(FORMAT_VERSION).toBe(1)
  })
})
