import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFINITIONS } from '../src/definition.js'
import { buildSourceIndex, endOfExpression, rangeForId, SOURCE_FILES } from '../src/source.js'

const SRC = join(import.meta.dirname, '..', 'src')
const read = (name: string) => readFileSync(join(SRC, name), 'utf8')

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim()

describe('balancing an expression rather than counting indentation', () => {
  it('closes on the delimiter that opened it', () => {
    const text = 'call({ a: [1, 2], b: { c: 3 } })\nafter'
    expect(text.slice(text.indexOf('('), endOfExpression(text, text.indexOf('(')))).toBe('({ a: [1, 2], b: { c: 3 } })')
  })

  it('is not closed by a brace inside a string', () => {
    const text = "call({ description: 'a } that is not a close', x: 1 })\nafter"
    expect(text.slice(0, endOfExpression(text, text.indexOf('(')))).toContain('x: 1 })')
  })

  it('is not closed by a brace inside a comment', () => {
    const text = 'call({\n  // } not this one\n  x: 1,\n})\nafter'
    expect(text.slice(0, endOfExpression(text, text.indexOf('(')))).toContain('x: 1,')
  })
})

describe('locating a construct by its id', () => {
  it('opens on the declaration rather than mid-call', () => {
    const text = read('workflow.ts')
    const range = rangeForId(text, 'workflow.ts', 'applyRemediation')
    const lines = text.split('\n')

    expect(range).toBeDefined()
    expect(lines[(range?.from ?? 1) - 1]).toContain('const applyRemediation = createStep({')
    expect(lines[(range?.to ?? 1) - 1]?.trim()).toBe('})')
  })

  it('says nothing about an id that is not there', () => {
    expect(rangeForId(read('workflow.ts'), 'workflow.ts', 'nosuchstep')).toBeUndefined()
  })
})

describe('the index the demo reads', () => {
  const index = buildSourceIndex()

  it('carries every file it claims to', () => {
    expect(index.files.map((file) => file.path)).toEqual([...SOURCE_FILES])
    expect(index.files.every((file) => file.text.length > 0)).toBe(true)
  })

  it('resolves every step and every tool to a range inside the file it names', () => {
    for (const definition of DEFINITIONS) {
      const ranges = index.ranges[definition.id] ?? {}
      const addressable = definition.nodes.filter(
        (node) => node.stepId !== undefined || node.toolId !== undefined || node.anchor !== undefined,
      )

      for (const node of addressable) {
        const range = ranges[node.id]
        expect(range, `${definition.id}/${node.id}`).toBeDefined()

        const file = index.files.find((candidate) => candidate.path === range?.file)
        const lines = file?.text.split('\n') ?? []
        expect(range?.from ?? 0).toBeGreaterThan(0)
        expect(range?.to ?? 0).toBeGreaterThanOrEqual(range?.from ?? 0)
        expect(lines.length).toBeGreaterThanOrEqual(range?.to ?? 0)
      }
    }
  })

  it('points a step range at a block that names that step', () => {
    const ranges = index.ranges['incident-response'] ?? {}
    const file = index.files.find((candidate) => candidate.path === 'workflow.ts')
    const lines = file?.text.split('\n') ?? []

    for (const [nodeId, range] of Object.entries(ranges)) {
      if (range.file !== 'workflow.ts') continue
      const block = lines.slice(range.from - 1, range.to).join('\n')
      const node = DEFINITIONS.find((definition) => definition.id === 'incident-response')?.nodes.find(
        (candidate) => candidate.id === nodeId,
      )
      if (node?.stepId === undefined) continue
      expect(block, nodeId).toContain(`id: '${node.stepId}'`)
    }
  })
})

describe('the integration diff describes code that really exists', () => {
  it.each(DEFINITIONS.map((definition) => [definition.id, definition] as const))('%s', (_id, definition) => {
    const corpus = collapse(SOURCE_FILES.map((name) => read(name)).join('\n'))

    for (const line of definition.integration) {
      if (line.kind === 'removed' || line.text.trim() === '') continue
      expect(corpus, `${definition.id}: ${line.text}`).toContain(collapse(line.text))
    }
  })

  it('claims at least one line was added, and one line replaced', () => {
    for (const definition of DEFINITIONS) {
      expect(definition.integration.some((line) => line.kind === 'added')).toBe(true)
      expect(definition.integration.some((line) => line.kind === 'removed')).toBe(true)
      expect(definition.integration.some((line) => line.kind === undefined)).toBe(true)
    }
  })
})
