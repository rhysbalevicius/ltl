import { describe, expect, it } from 'vitest'
import { run } from '../src/index.js'

describe('ltl cli', () => {
  it('prints usage and exits 0 on --help', async () => {
    const result = await run(['--help'])
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('ltl check <trace...> --rules <file>')
    expect(result.stdout).toContain('Exit codes:')
  })

  it('exits 2 with no arguments', async () => {
    expect((await run([])).code).toBe(2)
  })

  it('exits 2 on an unknown command', async () => {
    const result = await run(['nope'])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain("unknown command 'nope'")
  })
})
