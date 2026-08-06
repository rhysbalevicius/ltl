import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describeFormula, LTL, P, Patterns, Presets, Reachability, Checks, DEFAULT_WITHIN } from '@rhysbalevicius/ltl-core'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = dirname(dirname(import.meta.dirname))
const DOCS = join(ROOT, 'apps', 'site', 'src', 'content', 'docs')

// Inside the workspace rather than in a temp directory, so `@rhysbalevicius/*` resolves the way it does for a reader.
const workspace = join(ROOT, 'examples', '.docs-check')

afterAll(() => {
  rmSync(workspace, { recursive: true, force: true })
})

type Block = { file: string; line: number; code: string; checked: boolean }

/**
 * Every fenced TypeScript block in the documentation.
 *
 * A block tagged ```ts is code a reader will copy, so it has to compile. One tagged ```ts no-check is a fragment shown for
 * shape rather than for running, and is skipped — the tag makes that a decision rather than an omission.
 */
function blocksOf(file: string): Block[] {
  const text = readFileSync(join(DOCS, file), 'utf8')
  // A fenced block inside a component's slot is indented, and the fence is still a fence.
  const lines = text.split('\n')
  const blocks: Block[] = []

  let open: { line: number; code: string[]; checked: boolean } | undefined
  for (const [index, line] of lines.entries()) {
    const fence = line.trim()
    if (open === undefined) {
      if (fence === '```ts') open = { line: index + 1, code: [], checked: true }
      else if (fence === '```ts no-check') open = { line: index + 1, code: [], checked: false }
      continue
    }
    if (fence === '```') {
      blocks.push({ file, line: open.line, code: open.code.join('\n'), checked: open.checked })
      open = undefined
      continue
    }
    open.code.push(line)
  }

  return blocks
}

/** Every page on the site, relative to the content root, so a failure names the file a reader would open. */
function pagesUnder(directory: string, prefix = ''): string[] {
  return readdirSync(join(DOCS, directory), { withFileTypes: true }).flatMap((entry) => {
    const here = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) return pagesUnder(join(directory, entry.name), here)
    return entry.name.endsWith('.mdx') || entry.name.endsWith('.md') ? [here] : []
  })
}

const FILES = pagesUnder('.').sort()

/**
 * Names a documented example uses without introducing, so a snippet can show the interesting line and nothing else.
 *
 * A block that imports or declares a name for itself keeps its own version: the prelude fills gaps rather than competing, so
 * an example demonstrating an import is still checking that import.
 */
const PRELUDE_LINES = `
import {
  checkTrace, Checks, createMonitor, describeFormula, DEFAULT_WITHIN, formulaSchema, formulaToJSON,
  lintNames, lintRules, LTL, P, parseFormula, Patterns, Presets,
} from '@rhysbalevicius/ltl-core'
import type {
  Action, Formula, FormulaJson, Matcher, MonitorSpec, Rule, TraceEvent, TraceEventKind,
  VerdictEvent, VerdictStatus,
} from '@rhysbalevicius/ltl-core'
import {
  createTraceSource, guardedStepIds, guardStep, guardTools, guardWorkflow,
  observeRun, payloadHash, policyFor, VIOLATION_KEY,
} from '@rhysbalevicius/ltl-mastra'
import type { Policy } from '@rhysbalevicius/ltl-mastra'

type ExampleTool = { readonly id: string; execute: (...args: readonly never[]) => unknown }
declare const queryMetrics: ExampleTool
declare const restartService: ExampleTool
declare const purgeLogs: ExampleTool
declare const incidentWorkflow: { steps: Record<string, never>; createRun: () => Promise<never> }
declare const spec: MonitorSpec
declare const SPEC: MonitorSpec
declare const SEC_01: Rule
declare const HITL_01: Rule
declare const SAFE_01: Rule
declare const monitor: ReturnType<typeof createMonitor>
declare const tools: Record<string, ExampleTool>
declare const workflow: { steps: Record<string, never> }
declare const recorder: { path: string; record: (event: TraceEvent) => void }
type RuleManifestEntry = { id: string; description: string; mode: Action; text: string; formula?: FormulaJson }
type TraceManifestEntry = { id: string; runId: string; events: number; outcome: string; verdicts: string }
declare const detail: unknown
declare const run: { start: (input: unknown) => Promise<{ status: string }>; resume: (input: unknown) => Promise<unknown> }
declare const source: ReturnType<typeof createTraceSource>
declare const policy: Policy
declare const allTools: Record<string, ExampleTool>
declare const events: readonly TraceEvent[]
declare const logger: { warn: (message: string, fields: Record<string, unknown>) => void }
declare const report: (decision: { action: Action; event: TraceEvent; verdicts: readonly VerdictEvent[] }) => void
declare const expect: (value: unknown) => { toEqual: (other: unknown) => void }
declare const f: Formula
declare const g: Formula
declare const consistency: (spec: MonitorSpec) => Promise<{ consistent: boolean; conflict?: readonly string[] }>
declare const vacuity: unknown
declare const verify: unknown
declare const witness: unknown
declare const resolve: (value: never, byName: (name: string) => Matcher) => { formula: Formula; label: string }
declare const rule: (
  preset: string, parts: readonly string[], description: string, formula: Formula, options: never,
) => Rule
declare const define: <S>(definition: never) => never
declare const isCall: (event: TraceEvent, tool?: string) => boolean
type ToolRef = string | Matcher | Formula
type PresetOptions = { id?: string; description?: string; mode?: Action }
type ToolBudgetOptions = { tool: string; max: number }
type FormulaInput = Formula | Matcher
export {}
`
  .trim()
  .split('\n')

/** The names a snippet brings in or declares for itself, which the prelude then leaves alone. */
function ownNames(code: string): Set<string> {
  const names = new Set<string>()
  for (const match of code.matchAll(/^\s*(?:export\s+)?(?:declare\s+)?(?:const|let|type|interface|function|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    names.add(match[1] as string)
  }
  for (const match of code.matchAll(/^import\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of (match[1] as string).split(',')) {
      const name = part.trim().split(/\s+as\s+/).at(-1)?.trim()
      if (name !== undefined && name !== '') names.add(name)
    }
  }
  return names
}

/** The prelude with anything the snippet defines for itself removed, so the two cannot collide. */
function preludeFor(code: string): string {
  const own = ownNames(code)
  const kept: string[] = []
  let dropping = false

  for (const line of PRELUDE_LINES) {
    if (dropping) {
      kept.push(own.size === 0 ? line : line.replace(/\b([A-Za-z_$][\w$]*)\b,/g, (whole, name: string) => (own.has(name) ? '' : whole)))
      if (line.startsWith('}')) dropping = false
      continue
    }
    if (line.startsWith('import ') && line.endsWith('{')) {
      kept.push(line)
      dropping = true
      continue
    }
    const declared = /^(?:declare const|type)\s+([A-Za-z_$][\w$]*)/.exec(line)
    if (declared !== null && own.has(declared[1] as string)) continue
    kept.push(line)
  }

  return kept.join('\n')
}

describe('every documented example compiles', () => {
  const all = FILES.flatMap(blocksOf)
  const blocks = all.filter((block) => block.checked)

  it('found blocks in every page', () => {
    expect(FILES.length).toBeGreaterThanOrEqual(8)
    expect(blocks.length).toBeGreaterThan(20)
  })

  it('keeps the unchecked blocks to the few that are genuinely fragments', () => {
    // The tag exists for a reference table and for object-literal members shown where they belong; it is not an escape hatch.
    const skipped = all.filter((block) => !block.checked)
    expect(skipped.length).toBeLessThanOrEqual(Math.floor(all.length / 6))
  })

  it('typechecks against the workspace', () => {
    // One file per block, compiled together: a snippet that drifts from the API fails the build rather than rotting quietly.
    const dir = join(workspace, 'blocks')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const names: string[] = []

    for (const [index, block] of blocks.entries()) {
      const name = `block${index}.ts`
      names.push(name)
      writeFileSync(
        join(dir, name),
        `${preludeFor(block.code)}\n// ${block.file}:${block.line}\n${block.code}\n`,
        { flag: 'w' },
      )
    }

    const output = compile(dir, names)
    expect(output, output).toBe('')
  }, 180_000)
})

function compile(dir: string, names: readonly string[]): string {
  const tsconfig = {
    extends: join(ROOT, 'tsconfig.base.json'),
    compilerOptions: {
      noEmit: true,
      lib: ['ES2022', 'DOM'],
      types: ['node'],
      // A snippet shows the line that matters; unused imports in the prelude are the price and are not a defect.
      noUnusedLocals: false,
      noUnusedParameters: false,
      skipLibCheck: true,
    },
    include: names,
  }
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2))

  try {
    execFileSync(join(ROOT, 'node_modules', '.bin', 'tsc'), ['--noEmit', '-p', join(dir, 'tsconfig.json')], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return ''
  } catch (error) {
    return (error as { stdout?: string; stderr?: string }).stdout ?? String(error)
  }
}

/**
 * The printed forms quoted in the documentation, checked against the printer.
 *
 * These are the claims a reader is most likely to rely on and least likely to verify, and they are exactly the ones that go
 * stale when an operator's rendering changes.
 */
describe('the printed forms the documentation quotes', () => {
  const quoted: readonly [string, unknown][] = [
    [
      'G(toolCall(restartService) -> O toolResult(queryMetrics))',
      Presets.requireBefore('restartService', 'queryMetrics').formula,
    ],
    ['G(toolCall(restartService) -> O runResume)', Presets.requireHumanBefore('restartService').formula],
    ['G(stepStart(restartService) -> O runResume)', Presets.requireHumanBefore(P.stepStart('restartService')).formula],
    ['G(O toolCall(publish) -> !toolCall(edit))', Presets.neverAfter('publish', 'edit').formula],
    ['G(toolCall(fetch) -> F<=3 toolResult(fetch))', Presets.respondWithin('fetch', 'fetch', { within: 3 }).formula],
    ['G(!toolCall(purgeLogs))', Patterns.absence(P.toolCall('purgeLogs'))],
    [
      'G(O toolCall(publish) -> !toolCall(purgeLogs))',
      Patterns.absence(P.toolCall('purgeLogs'), { scope: { after: P.toolCall('publish') } }),
    ],
    ['G(toolCall(deploy) -> O toolResult(approve))', Patterns.precedence(P.toolResult('approve'), P.toolCall('deploy'))],
    ['G(toolCall -> F<=4 toolResult)', Patterns.response(P.toolCall(), P.toolResult(), { within: 4 })],
    ['toolCall(restartService, amount > 1000)', LTL.atom(P.toolCall('restartService', { amount: P.gt(1000) }))],
    ['AG EF stepStart(notifyChannel)', Reachability.alwaysReachable('notifyChannel').formula],
    [
      'AG(stepStart(escalate) -> EF stepStart(closeIncident))',
      Reachability.neverForeclosed('escalate', 'closeIncident').formula,
    ],
  ]

  it.each(quoted)('prints as %s', (expected, formula) => {
    expect(describeFormula(formula as never)).toBe(expected)
  })

  it('quotes the generated ids correctly', () => {
    expect(Presets.requireBefore('restartService', 'queryMetrics').id).toBe('PRESET/require-before/restartService')
    expect(Presets.neverAfter('publish', 'edit').id).toBe('PRESET/never-after/publish-edit')
  })

  it('quotes the check labels correctly', () => {
    expect(Checks.loop({ n: 3 }).label).toBe('loop(n=3)')
    expect(Checks.duplicateCall({ window: 5 }).label).toBe('duplicateCall(window=5)')
    expect(Checks.callBudget({ max: 8 }).label).toBe('callBudget(max=8)')
    expect(Checks.callBudget({ tool: 'search', max: 2 }).label).toBe('callBudget(search, max=2)')
  })

  it('quotes the default window correctly', () => {
    expect(DEFAULT_WITHIN).toBe(20)
  })
})
