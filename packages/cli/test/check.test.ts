import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { run } from '../src/index.js'
import { CANCELED, CLEAN, LOOPING, OVER_LIMIT, VIOLATING } from './fixtures/corpus.js'
import type { TraceEvent } from '@rhysbalevicius/ltl-core'

const workspace = mkdtempSync(join(tmpdir(), 'ltl-cli-'))
const rulesPath = join(workspace, 'rules.ts')
const traceDir = join(workspace, 'traces')

function writeTrace(name: string, events: readonly TraceEvent[]): string {
  const path = join(traceDir, `${name}.jsonl`)
  writeFileSync(path, events.map((event) => `${JSON.stringify(event)}\n`).join(''))
  return path
}

beforeAll(() => {
  mkdirSync(traceDir, { recursive: true })
  writeFileSync(
    rulesPath,
    `export { SPEC as default } from '${join(import.meta.dirname, 'fixtures', 'corpus.ts')}'\n`,
  )
  writeTrace('clean', CLEAN)
  writeTrace('violating', VIOLATING)
  writeTrace('canceled', CANCELED)
  writeTrace('looping', LOOPING)
  writeTrace('over-limit', OVER_LIMIT)
})

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

const check = (...args: string[]) => run(['check', ...args, '--rules', rulesPath, '--no-write'])

describe('exit codes', () => {
  it('exits 0 on a clean corpus, with and without strict', async () => {
    const trace = join(traceDir, 'clean.jsonl')
    expect((await check(trace)).code).toBe(0)
    expect((await check(trace, '--strict')).code).toBe(0)
  })

  it('exits 1 on a violating corpus, with and without strict', async () => {
    const trace = join(traceDir, 'violating.jsonl')
    expect((await check(trace)).code).toBe(1)
    expect((await check(trace, '--strict')).code).toBe(1)
  })

  it('exits 0 on a canceled run by default and 1 under strict', async () => {
    const trace = join(traceDir, 'canceled.jsonl')
    const lenient = await check(trace)
    const strict = await check(trace, '--strict')

    expect(lenient.code).toBe(0)
    expect(lenient.stdout).toContain('1 unresolved')
    expect(lenient.stdout).toContain('use --strict')

    expect(strict.code).toBe(1)
    expect(strict.stdout).toContain('OBS-01  unresolved')
  })

  it('exits 1 over the whole directory, where one trace is enough to fail it', async () => {
    expect((await check(traceDir)).code).toBe(1)
  })

  it('exits 2 on usage and configuration errors', async () => {
    expect((await run(['check'])).code).toBe(2)
    expect((await run(['check', traceDir])).code).toBe(2)
    expect((await run(['check', '--rules'])).code).toBe(2)
    expect((await run(['check', traceDir, '--rules', rulesPath, '--nope'])).code).toBe(2)
    expect((await run(['check', join(workspace, 'missing.jsonl'), '--rules', rulesPath])).code).toBe(2)
    expect((await run(['check', traceDir, '--rules', join(workspace, 'missing.ts')])).code).toBe(2)
  })

  it('names what went wrong on a configuration error', async () => {
    const result = await run(['check', traceDir, '--rules', join(workspace, 'missing.ts')])
    expect(result.stderr).toContain('cannot read rules')
    expect(result.stdout).toBe('')
  })
})

describe('imperfect recordings', () => {
  it('keeps the prefix of a trace cut off mid-write, exactly as the recorder promises', async () => {
    // A run killed mid-append leaves half an object on its final line; the prefix above it is the evidence the trace
    // exists to preserve, so the check reads it instead of refusing the file.
    const path = join(workspace, 'imperfect', 'killed.jsonl')
    mkdirSync(join(workspace, 'imperfect'), { recursive: true })
    writeFileSync(
      path,
      VIOLATING.map((event) => JSON.stringify(event)).join('\n') + '\n{"runId":"cut","seq":99,"ts',
    )

    const result = await check(path)
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('SEC-01')
  })

  it('still refuses a trace that is corrupt in the middle', async () => {
    const path = join(workspace, 'imperfect', 'corrupt.jsonl')
    mkdirSync(join(workspace, 'imperfect'), { recursive: true })
    writeFileSync(path, '{"runId":"r","seq":0,"ts":0,"kind":"tool.call"}\nnot json\n{"runId":"r","seq":2,"ts":2,"kind":"run.finish"}\n')

    const result = await check(path)
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('not valid JSON')
  })

  it('reads an empty trace as unresolved: lenient by default, failing under strict', async () => {
    const path = join(workspace, 'imperfect', 'empty.jsonl')
    mkdirSync(join(workspace, 'imperfect'), { recursive: true })
    writeFileSync(path, '')

    const lenient = await check(path)
    expect(lenient.code).toBe(0)
    expect(lenient.stdout).toContain('0 satisfied')
    expect(lenient.stdout).toMatch(/[1-9]\d* unresolved/)

    const strict = await check(path, '--strict')
    expect(strict.code).toBe(1)
    expect(strict.stdout).toContain('the trace is empty')
  })
})

describe('what it reports', () => {
  it('lists each violation with its rule id, trace, and event position', async () => {
    const result = await check(join(traceDir, 'violating.jsonl'))
    expect(result.stdout).toContain('violating  SEC-01  violated  at seq 0 (tool.call transferFunds)')
    expect(result.stdout).toContain('O toolResult(approve)')
    expect(result.stdout).toContain('violating  SAFE-01  violated  at seq 2 (tool.call dropTable)')
  })

  it('reports each broken rule once, not once per verdict in its stream', async () => {
    const result = await check(join(traceDir, 'violating.jsonl'))
    const lines = result.stdout.split('\n').filter((line) => line.includes(' at seq '))
    expect(lines).toHaveLength(2)
    expect(lines.every((line) => line.includes('violated'))).toBe(true)
    expect(new Set(lines.map((line) => line.trim().split(/\s+/)[1])).size).toBe(2)
  })

  it('reports the native checks the same way as the rules', async () => {
    const result = await check(join(traceDir, 'looping.jsonl'))
    expect(result.code).toBe(1)
    expect(result.stdout).toContain('looping  CHECK/loop/3  violated')
  })

  it('skips the verdict streams a previous run wrote beside the traces', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'ltl-cli-out-'))
    writeFileSync(join(scratch, 'one.jsonl'), CLEAN.map((event) => `${JSON.stringify(event)}\n`).join(''))
    const first = await run(['check', scratch, '--rules', rulesPath])
    const second = await run(['check', scratch, '--rules', rulesPath])

    expect(first.code).toBe(0)
    expect(second.code).toBe(0)
    expect(second.stdout).toContain('1 trace,')
    rmSync(scratch, { recursive: true, force: true })
  })
})

describe('lint warnings', () => {
  it('go to stderr and never change the exit code', async () => {
    const lintRules = join(import.meta.dirname, 'fixtures', 'lint-rules.ts')

    const result = await run(['check', join(traceDir, 'clean.jsonl'), '--rules', lintRules, '--no-write'])
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('warning:')
    expect(result.stderr).toContain('obligations open per rule')
  })
})

describe('artifacts on disk', () => {
  it('writes a verdict stream per trace and one summary', async () => {
    const out = join(workspace, 'artifacts')
    const result = await run(['check', traceDir, '--rules', rulesPath, '--out', out])

    expect(result.code).toBe(1)
    for (const id of ['clean', 'violating', 'canceled', 'looping', 'over-limit']) {
      expect(existsSync(join(out, `${id}.verdicts.jsonl`))).toBe(true)
    }

    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'))
    expect(summary.formatVersion).toBe(1)
    expect(summary.matrix.traces).toHaveLength(5)
    expect(summary.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(summary.counts.unresolved).toBe(1)
  })

  it('writes beside each trace when no output directory is given', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'ltl-cli-beside-'))
    const trace = join(scratch, 'run-1.jsonl')
    writeFileSync(trace, VIOLATING.map((event) => `${JSON.stringify(event)}\n`).join(''))

    expect((await run(['check', trace, '--rules', rulesPath])).code).toBe(1)
    expect(existsSync(join(scratch, 'run-1.verdicts.jsonl'))).toBe(true)
    expect(existsSync(join(scratch, 'summary.json'))).toBe(true)
    rmSync(scratch, { recursive: true, force: true })
  })

  it('writes nothing under --no-write', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'ltl-cli-dry-'))
    const trace = join(scratch, 'run-1.jsonl')
    writeFileSync(trace, CLEAN.map((event) => `${JSON.stringify(event)}\n`).join(''))

    await run(['check', trace, '--rules', rulesPath, '--no-write'])
    expect(existsSync(join(scratch, 'run-1.verdicts.jsonl'))).toBe(false)
    expect(existsSync(join(scratch, 'summary.json'))).toBe(false)
    rmSync(scratch, { recursive: true, force: true })
  })
})

describe('rule sets as data', () => {
  it('loads a JSON rule set through the same construction path', async () => {
    const jsonRules = join(workspace, 'rules.json')
    writeFileSync(
      jsonRules,
      JSON.stringify({
        rules: [
          {
            id: 'SEC-01',
            description: 'transferFunds requires a prior approval in this run',
            mode: 'deny',
            formula: {
              kind: 'always',
              operand: {
                kind: 'implies',
                antecedent: { kind: 'atom', matcher: { kind: 'tool.call', name: 'transferFunds' } },
                consequent: {
                  kind: 'once',
                  operand: { kind: 'atom', matcher: { kind: 'tool.result', name: 'approve' } },
                },
              },
            },
          },
        ],
        checks: [{ kind: 'callBudget', max: 2 }],
      }),
    )

    const clean = await run(['check', join(traceDir, 'clean.jsonl'), '--rules', jsonRules, '--no-write'])
    const violating = await run(['check', join(traceDir, 'violating.jsonl'), '--rules', jsonRules, '--no-write'])

    expect(clean.code).toBe(0)
    expect(violating.code).toBe(1)
    expect(violating.stdout).toContain('SEC-01  violated')
  })

  it('rejects a malformed JSON rule set with a usage exit and a precise path', async () => {
    const broken = join(workspace, 'broken.json')
    writeFileSync(
      broken,
      JSON.stringify({
        rules: [
          {
            id: 'X',
            description: 'unbounded',
            formula: { kind: 'eventually', operand: { kind: 'atom', matcher: { kind: 'tool.result' } } },
          },
        ],
      }),
    )

    const result = await run(['check', traceDir, '--rules', broken])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('rules[0].formula.within')
    expect(result.stderr).toContain('requires a bound')
  })

  it('rejects an unknown check kind', async () => {
    const broken = join(workspace, 'broken-check.json')
    writeFileSync(broken, JSON.stringify({ rules: [], checks: [{ kind: 'telepathy' }] }))
    const result = await run(['check', traceDir, '--rules', broken])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('checks[0].kind')
  })
})
