import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { run } from '../src/index.js'
import { loadSpec, loadTraces } from '../src/load.js'
import { CLEAN, VIOLATING } from './fixtures/corpus.js'
import type { TraceEvent } from '@rhysbalevicius/ltl-core'

const workspace = mkdtempSync(join(tmpdir(), 'ltl-paths-'))
const rulesPath = join(workspace, 'rules.ts')

function writeTrace(path: string, events: readonly TraceEvent[]): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, events.map((event) => `${JSON.stringify(event)}\n`).join(''))
  return path
}

beforeAll(() => {
  writeFileSync(
    rulesPath,
    `export { SPEC as default } from '${join(import.meta.dirname, 'fixtures', 'corpus.ts')}'\n`,
  )
})

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

type Summary = {
  traces: { id: string; verdicts: string }[]
  rules: { id: string; mode: string }[]
  matrix: { traces: string[] }
}

describe('two traces with the same file name', () => {
  const root = join(workspace, 'collide')

  beforeAll(() => {
    writeTrace(join(root, 'monday', 'run.jsonl'), CLEAN)
    writeTrace(join(root, 'tuesday', 'run.jsonl'), VIOLATING)
  })

  it('does not let one hide the other', async () => {
    // A shared id would key one verdict stream, silently discarding the other trace's failures and exiting clean.
    const result = await run(['check', root, '--rules', rulesPath, '--no-write'])

    expect(result.code).toBe(1)
    expect(result.stdout).toContain('2 traces')
    expect(result.stdout).toContain('SEC-01  violated')
  })

  it('names them by where they came from', () => {
    const ids = loadTraces([root]).map((trace) => trace.id)
    expect(new Set(ids).size).toBe(2)
    expect(ids).toEqual(['monday-run', 'tuesday-run'])
  })

  it('writes a separate verdict stream for each', async () => {
    const out = join(workspace, 'collide-out')
    await run(['check', root, '--rules', rulesPath, '--out', out])

    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as Summary
    expect(summary.traces.map((trace) => trace.id)).toEqual(['monday-run', 'tuesday-run'])
    for (const trace of summary.traces) {
      expect(readFileSync(join(out, trace.verdicts), 'utf8').length).toBeGreaterThan(0)
    }
  })

  it('leaves a single trace with its plain name', () => {
    expect(loadTraces([join(root, 'monday', 'run.jsonl')]).map((trace) => trace.id)).toEqual(['run'])
  })
})

describe('where the summary says the verdicts are', () => {
  it('records paths that resolve from the summary itself', async () => {
    // Without --out each stream lands beside its own trace while the summary lands beside the first, so a bare file name
    // would only ever find the trace that happened to be listed first.
    const root = join(workspace, 'scattered')
    writeTrace(join(root, 'a', 'first.jsonl'), CLEAN)
    writeTrace(join(root, 'b', 'second.jsonl'), CLEAN)

    await run(['check', join(root, 'a', 'first.jsonl'), join(root, 'b', 'second.jsonl'), '--rules', rulesPath])

    const summaryPath = join(root, 'a', 'summary.json')
    const summary = JSON.parse(readFileSync(summaryPath, 'utf8')) as Summary
    for (const trace of summary.traces) {
      expect(isAbsolute(trace.verdicts)).toBe(false)
      expect(readFileSync(resolve(dirname(summaryPath), trace.verdicts), 'utf8').length).toBeGreaterThan(0)
    }
    expect(summary.traces.map((trace) => trace.verdicts)).toEqual([
      'first.verdicts.jsonl',
      '../b/second.verdicts.jsonl',
    ])
  })

  it('keeps them beside the summary when --out puts them there', async () => {
    const root = join(workspace, 'gathered')
    const out = join(workspace, 'gathered-out')
    writeTrace(join(root, 'a', 'first.jsonl'), CLEAN)
    writeTrace(join(root, 'b', 'second.jsonl'), CLEAN)

    await run(['check', root, '--rules', rulesPath, '--out', out])

    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as Summary
    expect(summary.traces.map((trace) => trace.verdicts)).toEqual([
      'first.verdicts.jsonl',
      'second.verdicts.jsonl',
    ])
  })
})

describe('traces reached through a symlink', () => {
  it('follows a linked directory', async () => {
    const root = join(workspace, 'linked')
    const real = join(workspace, 'linked-target')
    writeTrace(join(real, 'run.jsonl'), VIOLATING)
    mkdirSync(root, { recursive: true })
    symlinkSync(real, join(root, 'inbox'), 'dir')

    const result = await run(['check', root, '--rules', rulesPath, '--no-write'])
    expect(result.stdout).toContain('1 trace,')
    expect(result.code).toBe(1)
  })

  it('follows a linked file', () => {
    const root = join(workspace, 'linked-file')
    const real = writeTrace(join(workspace, 'linked-file-target', 'run.jsonl'), CLEAN)
    mkdirSync(root, { recursive: true })
    symlinkSync(real, join(root, 'copy.jsonl'), 'file')

    expect(loadTraces([root]).map((trace) => trace.id)).toEqual(['copy'])
  })

  it('terminates when a link points at an ancestor', () => {
    const root = join(workspace, 'cycle')
    writeTrace(join(root, 'run.jsonl'), CLEAN)
    symlinkSync(root, join(root, 'self'), 'dir')

    expect(loadTraces([root]).map((trace) => trace.id)).toEqual(['run'])
  })

  it('ignores a link with nothing on the other end', () => {
    const root = join(workspace, 'broken-link')
    writeTrace(join(root, 'run.jsonl'), CLEAN)
    symlinkSync(join(workspace, 'nowhere.jsonl'), join(root, 'dangling.jsonl'), 'file')

    expect(loadTraces([root]).map((trace) => trace.id)).toEqual(['run'])
  })
})

describe('a destination that cannot be written', () => {
  it('reports a configuration error rather than failing the check', async () => {
    const blocker = join(workspace, 'not-a-directory')
    writeFileSync(blocker, 'occupied')
    const trace = writeTrace(join(workspace, 'writable', 'run.jsonl'), CLEAN)

    const result = await run(['check', trace, '--rules', rulesPath, '--out', blocker])
    expect(result.code).toBe(2)
    expect(result.stderr).toContain('cannot write artifacts')
    expect(result.stdout).toBe('')
  })
})

describe('a rule set that arrived as json', () => {
  const write = (name: string, document: unknown): string => {
    const path = join(workspace, name)
    writeFileSync(path, `${JSON.stringify(document, null, 2)}\n`)
    return path
  }

  const ALWAYS_SAFE = {
    kind: 'always',
    operand: { kind: 'not', operand: { kind: 'atom', matcher: { kind: 'tool.call', name: 'dropTable' } } },
  }

  const base = (extra: Record<string, unknown> = {}) => ({
    rules: [{ id: 'SAFE-01', description: 'dropTable never runs', formula: ALWAYS_SAFE }],
    ...extra,
  })

  it('refuses a mode that is not an action', async () => {
    const path = write('bad-mode.json', {
      rules: [{ id: 'SAFE-01', description: 'd', formula: ALWAYS_SAFE, mode: 'panic' }],
    })
    await expect(loadSpec(path)).rejects.toThrow('rules[0].mode must be one of observe, deny, suspend, abort')
  })

  it('refuses a rule with no id', async () => {
    const path = write('no-id.json', { rules: [{ description: 'd', formula: ALWAYS_SAFE }] })
    await expect(loadSpec(path)).rejects.toThrow('rules[0].id must be a non-empty string')
  })

  it('carries enforce through to the mode the engine will use', async () => {
    const spec = await loadSpec(write('enforced.json', base({ enforce: true })))
    expect(spec.enforce).toBe(true)
  })

  it('reports the enforced mode in the summary, not observe', async () => {
    const out = join(workspace, 'enforced-out')
    const trace = writeTrace(join(workspace, 'enforced-traces', 'run.jsonl'), CLEAN)
    await run(['check', trace, '--rules', write('enforced-2.json', base({ enforce: true })), '--out', out])

    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as Summary
    expect(summary.rules.map((rule) => rule.mode)).toEqual(['abort'])
  })

  it('refuses a check whose bound is not a positive integer', async () => {
    const path = write('bad-check.json', base({ checks: [{ kind: 'loop', n: 0 }] }))
    await expect(loadSpec(path)).rejects.toThrow('checks[0].n must be a positive integer')
  })

  it('refuses a check bound that is missing entirely', async () => {
    const path = write('missing-bound.json', base({ checks: [{ kind: 'callBudget' }] }))
    await expect(loadSpec(path)).rejects.toThrow('checks[0].max must be a positive integer')
  })

  it('accepts a well-formed check', async () => {
    const spec = await loadSpec(write('good-check.json', base({ checks: [{ kind: 'loop', n: 3, mode: 'deny' }] })))
    expect(spec.checks?.[0]?.mode).toBe('deny')
  })

  it('refuses an onViolation that is not an action', async () => {
    const path = write('bad-onviolation.json', base({ onViolation: 'shrug' }))
    await expect(loadSpec(path)).rejects.toThrow('onViolation must be one of')
  })
})
