import { describe, expect, it } from 'vitest'
import { run } from '../src/index'

describe('ltl cli', () => {
  it('prints usage and exits 0 on --help', () => {
    const result = run(['--help'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('ltl <command>')
  })

  it('exits 2 with no arguments', () => {
    expect(run([]).code).toBe(2)
  })

  it('exits 2 on an unknown command', () => {
    const result = run(['nope'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain("unknown command 'nope'")
  })
})
