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

describe('verify over the branching-time fragment', () => {
  const CTL_RULES = join(FIXTURES, 'ctl-rules.ts')
  const BRANCHING = join(FIXTURES, 'branching-workflow.ts')
  const GRAPH_ONLY = join(FIXTURES, 'graph-only.ts')

  it('dispatches quantified rules to the graph, fails the build, and shows the counterexample', async () => {
    const result = await analyze('verify', CTL_RULES, BRANCHING)

    expect(result.code).toBe(1)
    expect(result.stdout).toContain('holds        R1')
    expect(result.stdout).toContain('fails        R2')
    expect(result.stdout).toContain('holds        R3')
    expect(result.stdout).toContain('counterexample: intake -> riskCheck -> n2 -> escalate')
    expect(result.stdout).toContain('7 nodes, 8 edges (terminal-self-loop)')
    // The linear rule still verifies over the declared orders alongside.
    expect(result.stdout).toContain('L1')
  }, 60_000)

  it('labels what rests on an existential, in one line per result', async () => {
    const result = await analyze('verify', CTL_RULES, BRANCHING)
    const universalNote = 'universal over an existential — holds on the model; runtime conditions may still gate individual paths'
    expect(result.stdout.split(universalNote)).toHaveLength(3) // R1 and R3 hold on an inner EF; failing R2 speaks through its counterexample
  }, 60_000)

  it('writes the report with its ctl section, stamped like everything else', async () => {
    const out = join(workspace, 'verify-report.json')
    const result = await analyze('verify', CTL_RULES, BRANCHING, '--out', out)
    expect(result.code).toBe(1)

    const report = JSON.parse(readFileSync(out, 'utf8')) as {
      formatVersion: number
      ctl: {
        graph: { nodes: number; edges: number; conventions: string[] }
        results: { ruleId: string; formula: string; quantification: string; status: string; counterexample?: unknown }[]
      }
    }
    expect(report.formatVersion).toBe(1)
    expect(report.ctl.graph).toEqual({ nodes: 7, edges: 8, conventions: ['terminal-self-loop'] })
    expect(report.ctl.results.map((entry) => [entry.ruleId, entry.status])).toEqual([
      ['R1', 'holds'],
      ['R2', 'fails'],
      ['R3', 'holds'],
    ])
    expect(report.ctl.results.every((entry) => entry.quantification === 'universal')).toBe(true)
    expect(report.ctl.results[1]?.counterexample).toEqual({
      kind: 'path',
      nodes: ['intake', 'riskCheck', 'n2', 'escalate'],
    })
  }, 60_000)

  it('checks quantified rules against an exported graph with no adapter involved', async () => {
    const result = await analyze('verify', CTL_RULES, GRAPH_ONLY)
    // The linear rule cannot verify against a bare graph, and the error says where to point instead.
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('exports only a graph')
  }, 60_000)

  it('surfaces modeling warnings on stderr without touching the exit code', async () => {
    const result = await analyze('verify', CTL_RULES, BRANCHING)
    expect(result.stderr).toBe('')

    const parallel = join(workspace, 'parallel-workflow.mjs')
    const { writeFileSync } = await import('node:fs')
    writeFileSync(
      parallel,
      'export const workflow = { id: "par", stepGraph: [' +
        '{ type: "step", step: { id: "intake" } },' +
        '{ type: "parallel", steps: [{ type: "step", step: { id: "audit" } }, { type: "step", step: { id: "archive" } }] },' +
        '{ type: "step", step: { id: "notify" } }] }\n',
    )
    const warned = await analyze('verify', CTL_RULES, parallel)
    expect(warned.stderr).toContain('parallel arms are modeled as sibling regions')
    // Neither escalate nor riskCheck exists here, so every rule holds vacuously (the empty-label warnings say so);
    // the point is that a run full of warnings still exits clean.
    expect(warned.stderr).toContain('names no step in the graph')
    expect(warned.code).toBe(0)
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
