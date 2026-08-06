import { artifactBase } from './load.js'

export type SourceFile = { path: string; text: string }

/** A closed line range, one-based, the way an editor gutter counts. */
export type SourceRange = { file: string; from: number; to: number }

export type SourceIndex = {
  formatVersion: number
  files: readonly SourceFile[]
  ranges: Record<string, Record<string, SourceRange>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseSourceIndex(value: unknown): SourceIndex {
  if (!isRecord(value)) throw new Error('source.json must contain an object')
  if (typeof value['formatVersion'] !== 'number') throw new Error('source.json has no formatVersion')
  if (!Array.isArray(value['files'])) throw new Error('source.json has no files')
  if (!isRecord(value['ranges'])) throw new Error('source.json has no ranges')
  return value as unknown as SourceIndex
}

/**
 * Fetched the first time a reader opens the code panel, and not before.
 *
 * The source is a third of the artifacts by size and is wanted by a minority of visits, so it does not belong in the
 * document the graph needs to draw its first frame.
 */
export async function loadSource(directory: string): Promise<SourceIndex> {
  const response = await fetch(`${artifactBase(directory)}source.json`)
  if (!response.ok) throw new Error(`no source.json under ${directory}`)
  return parseSourceIndex(await response.json())
}

export function fileOf(index: SourceIndex, path: string): SourceFile | undefined {
  return index.files.find((file) => file.path === path)
}

export function rangeOf(index: SourceIndex, definitionId: string, nodeId: string): SourceRange | undefined {
  return index.ranges[definitionId]?.[nodeId]
}

/** Which files a definition actually reaches into, so the panel offers those and not the whole corpus. */
export function filesFor(index: SourceIndex, definitionId: string): string[] {
  const used = new Set(Object.values(index.ranges[definitionId] ?? {}).map((range) => range.file))
  return index.files.map((file) => file.path).filter((path) => used.has(path) || path === 'rules.ts')
}
