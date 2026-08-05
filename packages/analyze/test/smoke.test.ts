import { describe, expect, it } from 'vitest'
import { info } from '../src/index.js'

describe('the capability probe the CLI reads after its dynamic import', () => {
  it('names every analysis this build offers', () => {
    expect(info.formatVersion).toBe(1)
    expect([...info.commands].sort()).toEqual(['consistency', 'vacuity', 'verify', 'witness'])
  })
})
