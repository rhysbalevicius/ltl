import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { run } from '../src/index.js'
import { parseAnalyzeArgs } from '../src/analyze.js'

const workspace = mkdtempSync(join(tmpdir(), 'ltl-analyze-'))
const FIXTURES = join(import.meta.dirname, 'fixtures')
const RULES = join(FIXTURES, 'analyze-rules.ts')
const WORKFLOW = join(FIXTURES, 'workflow.ts')

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

const analyze = (...args: string[]) => run(['analyze', ...args])

describe('reading the arguments', () => {
  it('fills positionals into whatever the flags left open', () => {
    expect(parseAnalyzeArgs(['witness', 'rules.ts', 'SEC-01'])).toEqual({
      command: 'witness',
      rules: 'rules.ts',
      rule: 'SEC-01',
    })
    expect(parseAnalyzeArgs(['witness', '--rules', 'rules.ts', 'SEC-01'])).toEqual({
      command: 'witness',
      rules: 'rules.ts',
      rule: 'SEC-01',
    })
  })

  it('names what is missing', () => {
    expect(() => parseAnalyzeArgs([])).toThrow(/vacuity, consistency, verify, witness/)
    expect(() => parseAnalyzeArgs(['vacuity'])).toThrow(/rules file/)
    expect(() => parseAnalyzeArgs(['witness', 'rules.ts'])).toThrow(/id of the rule/)
    expect(() => parseAnalyzeArgs(['verify', 'rules.ts'])).toThrow(/workflow/)
    expect(() => parseAnalyzeArgs(['vacuity', 'rules.ts', 'extra'])).toThrow(/does not take extra/)
    expect(() => parseAnalyzeArgs(['vacuity', 'rules.ts', '--horizon', 'x'])).toThrow(/positive integer/)
    expect(() => parseAnalyzeArgs(['nope', 'rules.ts'])).toThrow(/got nope/)
  })
})

describe('exit codes', () => {
  it('exits 2 on usage and configuration errors', async () => {
    expect((await analyze()).code).toBe(2)
    expect((await analyze('vacuity')).code).toBe(2)
    expect((await analyze('vacuity', join(workspace, 'missing.ts'))).code).toBe(2)
    expect((await analyze('verify', RULES, join(workspace, 'missing.ts'))).code).toBe(2)
  }, 60_000)

  it('exits 0 when an analysis found nothing to say', async () => {
    const result = await analyze('vacuity', RULES)
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('every rule can fire and can fail')
  }, 60_000)

  it('exits 1 when it did', async () => {
    const result = await analyze('verify', RULES, WORKFLOW)
    expect(result.code).toBe(1)
  }, 60_000)
})

describe('vacuity', () => {
  it('names a rule the rest of the set makes pointless', async () => {
    const rules = join(workspace, 'vacuous.json')
    const document = {
      rules: [
        {
          id: 'SAFE-01',
          description: 'no drops',
          formula: {
            kind: 'always',
            operand: { kind: 'not', operand: { kind: 'atom', matcher: { kind: 'tool.call', name: 'dropTable' } } },
          },
        },
        {
          id: 'AUDIT-01',
          description: 'a drop needs an approval',
          formula: {
            kind: 'always',
            operand: {
              kind: 'implies',
              antecedent: { kind: 'atom', matcher: { kind: 'tool.call', name: 'dropTable' } },
              consequent: { kind: 'once', operand: { kind: 'atom', matcher: { kind: 'tool.result', name: 'approve' } } },
            },
          },
        },
      ],
    }
    const { writeFileSync } = await import('node:fs')
    writeFileSync(rules, JSON.stringify(document))

    const result = await analyze('vacuity', rules)
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('never-fires')
    expect(result.stdout).toContain('AUDIT-01')
  }, 60_000)
})

describe('consistency', () => {
  it('produces a trace satisfying every rule, and can write it out', async () => {
    const out = join(workspace, 'witness.jsonl')
    const result = await analyze('consistency', RULES, '--out', out)

    expect(result.code).toBe(0)
    expect(result.stdout).toContain('every rule can hold at once')

    const written = readFileSync(out, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { seq: number })
    expect(written.length).toBeGreaterThan(0)
    expect(written.map((event) => event.seq)).toEqual(written.map((_, index) => index))
  }, 60_000)
})

describe('witness', () => {
  it('writes the shortest trace that breaks one rule', async () => {
    const out = join(workspace, 'sec.jsonl')
    const result = await analyze('witness', RULES, 'SEC-01', '--out', out)

    expect(result.code).toBe(0)
    expect(result.stdout).toContain('break SEC-01')
    expect(readFileSync(out, 'utf8')).toContain('transferFunds')
  }, 60_000)

  it('says so rather than inventing one', async () => {
    const result = await analyze('witness', RULES, '--rule', 'NOT-A-RULE')
    expect(result.code).toBe(0)
    expect(result.stdout).toContain('NOT-A-RULE')
  }, 60_000)
})

describe('verify', () => {
  it('fails a declaration that merely permits the wrong order', async () => {
    const result = await analyze('verify', RULES, WORKFLOW)

    expect(result.stdout).toContain('violated')
    expect(result.stdout).toContain('STEP-01')
    expect(result.stdout).toContain('transferFunds')
  }, 60_000)

  it('passes the same rules against a declaration that cannot', async () => {
    const rules = join(workspace, 'step-only.json')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(
      rules,
      JSON.stringify({
        rules: [
          {
            id: 'STEP-01',
            description: 'the transfer step runs only after the balance step finished',
            formula: {
              kind: 'always',
              operand: {
                kind: 'implies',
                antecedent: { kind: 'atom', matcher: { kind: 'step.start', name: 'transferFunds' } },
                consequent: {
                  kind: 'once',
                  operand: { kind: 'atom', matcher: { kind: 'step.finish', name: 'checkBalance' } },
                },
              },
            },
          },
        ],
      }),
    )

    const result = await run(['analyze', 'verify', rules, '--workflow', WORKFLOW])
    expect(result.stdout).toContain('violated')

    const ordered = await run(['analyze', 'verify', rules, '--workflow', join(FIXTURES, 'ordered-workflow.ts')])
    expect(ordered.code).toBe(0)
    expect(ordered.stdout).toContain('holds')
  }, 60_000)

  it('says a tool rule is out of scope rather than marking it clean', async () => {
    const result = await analyze('verify', RULES, WORKFLOW)
    expect(result.stdout).toContain('out-of-scope')
    expect(result.stdout).toContain('SEC-01')
    expect(result.stdout).toContain('monitor it at run time')
  }, 60_000)
})

describe('usage', () => {
  it('lists the analyses and says what they need', async () => {
    const usage = (await run(['--help'])).stdout
    expect(usage).toContain('ltl analyze')
    expect(usage).toContain('require @rhysbalevicius/ltl-analyze')
    for (const command of ['vacuity', 'consistency', 'verify', 'witness']) expect(usage).toContain(command)
  })
})
