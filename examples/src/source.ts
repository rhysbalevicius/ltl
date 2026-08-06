import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFINITIONS } from './definition.js'
import type { Definition } from './definition.js'

const SRC = dirname(fileURLToPath(import.meta.url))

/** The files the demo shows: everything a reader would have written themselves, and the rules that constrain it. */
export const SOURCE_FILES: readonly string[] = ['workflow.ts', 'responder.ts', 'tools.ts', 'rules.ts']

export type SourceFile = { path: string; text: string }

/** A closed line range, one-based, the way an editor gutter counts. */
export type SourceRange = { file: string; from: number; to: number }

export type SourceIndex = {
  formatVersion: number
  files: readonly SourceFile[]
  /** By definition, then by node: where that node is defined. */
  ranges: Record<string, Record<string, SourceRange>>
}

export const SOURCE_FORMAT_VERSION = 1

export const SOURCE_FILE = 'source.json'

const OPEN = new Set(['(', '[', '{'])
const CLOSE = new Set([')', ']', '}'])

/**
 * The end of the expression that starts at `start`, found by balancing delimiters rather than by counting indentation.
 *
 * String and comment content is skipped, so a brace inside a description or a regular expression does not close the block.
 * Reading the structure rather than the formatting is what lets the source be reformatted without silently shifting every
 * range the demo draws.
 */
export function endOfExpression(text: string, start: number): number {
  let depth = 0
  let index = start

  while (index < text.length) {
    const char = text[index] as string
    const next = text[index + 1]

    if (char === '/' && next === '/') {
      index = text.indexOf('\n', index)
      if (index < 0) return text.length
      continue
    }
    if (char === '/' && next === '*') {
      const close = text.indexOf('*/', index + 2)
      index = close < 0 ? text.length : close + 2
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      index += 1
      while (index < text.length && text[index] !== char) {
        index += text[index] === '\\' ? 2 : 1
      }
      index += 1
      continue
    }

    if (OPEN.has(char)) depth += 1
    if (CLOSE.has(char)) {
      depth -= 1
      if (depth === 0) return index + 1
    }
    index += 1
  }

  return text.length
}

const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length

/** The whole statement a definition sits in, so a range opens on `const transferFunds = createStep({` rather than mid-call. */
function statementStart(text: string, index: number): number {
  const newline = text.lastIndexOf('\n', index)
  return newline < 0 ? 0 : newline + 1
}

/**
 * Where a construct with this id is defined.
 *
 * `createStep({ id: 'x' })` and `createTool({ id: 'x' })` are the two shapes the scenarios use, and both name the id on the
 * line after the call opens — so the search is for the id and the walk is outward from it.
 */
export function rangeForId(text: string, file: string, id: string): SourceRange | undefined {
  const declaration = new RegExp(`create(?:Step|Tool)\\(\\{\\s*\\n\\s*id: '${id}',`, 'm').exec(text)
  if (declaration === null) return undefined

  const open = text.indexOf('(', declaration.index)
  const start = statementStart(text, declaration.index)
  const end = endOfExpression(text, open)

  return { file, from: lineOf(text, start), to: lineOf(text, end - 1) }
}

/** Where a node without a construct of its own lives, named by the definition as a literal to look for. */
export function rangeForAnchor(text: string, file: string, anchor: string): SourceRange | undefined {
  const index = text.indexOf(anchor)
  if (index < 0) return undefined
  const start = statementStart(text, index)
  const open = text.indexOf('(', index)
  const end = open < 0 ? index + anchor.length : endOfExpression(text, open)
  return { file, from: lineOf(text, start), to: lineOf(text, end - 1) }
}

const FILE_FOR: Readonly<Record<string, string>> = {
  'incident-response': 'workflow.ts',
  'oncall-responder': 'tools.ts',
}

function rangesFor(definition: Definition, sources: ReadonlyMap<string, string>): Record<string, SourceRange> {
  const ranges: Record<string, SourceRange> = {}

  for (const node of definition.nodes) {
    if (node.anchor !== undefined) {
      const file = node.anchorFile ?? FILE_FOR[definition.id] ?? 'workflow.ts'
      const found = rangeForAnchor(sources.get(file) ?? '', file, node.anchor)
      if (found !== undefined) ranges[node.id] = found
      continue
    }

    const id = node.stepId ?? node.toolId
    if (id === undefined) continue
    const file = node.stepId === undefined ? 'tools.ts' : 'workflow.ts'
    const found = rangeForId(sources.get(file) ?? '', file, id)
    if (found !== undefined) ranges[node.id] = found
  }

  return ranges
}

/**
 * Reads the scenario source and locates every node in it.
 *
 * The demo draws a graph; this is what lets it also show the code that graph was extracted from, with the step a reader
 * clicked on scrolled into view. It is generated rather than written down, so the two cannot disagree.
 */
export function buildSourceIndex(): SourceIndex {
  const sources = new Map(SOURCE_FILES.map((name) => [name, readFileSync(join(SRC, name), 'utf8')]))

  return {
    formatVersion: SOURCE_FORMAT_VERSION,
    files: SOURCE_FILES.map((path) => ({ path, text: sources.get(path) as string })),
    ranges: Object.fromEntries(DEFINITIONS.map((definition) => [definition.id, rangesFor(definition, sources)])),
  }
}
