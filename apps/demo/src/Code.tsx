import { useEffect, useMemo, useRef, useState } from 'react'
import type { Definition, IntegrationLine } from './scenario.js'
import type { SourceIndex, SourceRange } from './source.js'
import { fileOf, filesFor, rangeOf } from './source.js'
import { tokenizeLines } from './tokenize.js'
import type { Token } from './tokenize.js'

const TONE: Readonly<Record<Token['kind'], string>> = {
  plain: 'text-ink',
  keyword: 'text-pending',
  string: 'text-satisfied',
  comment: 'text-dim',
  number: 'text-satisfied',
  type: 'text-ink',
}

function Line({ tokens }: { tokens: readonly Token[] }) {
  return (
    <>
      {tokens.map((token, index) => (
        <span key={index} className={TONE[token.kind]}>
          {token.text}
        </span>
      ))}
    </>
  )
}

export type SourceViewProps = {
  index: SourceIndex
  definition: Definition
  /** The node whose definition should be marked and scrolled to. */
  nodeId?: string
}

/**
 * The real source, with the selected step marked.
 *
 * The graph is extracted from this code; showing them together is the only way to make that claim checkable by a reader
 * rather than believed. The ranges are generated from the source itself, so a step that moves takes its highlight with it.
 */
export function SourceView({ index, definition, nodeId }: SourceViewProps) {
  const range: SourceRange | undefined = nodeId === undefined ? undefined : rangeOf(index, definition.id, nodeId)
  const available = useMemo(() => filesFor(index, definition.id), [definition.id, index])
  const [chosen, setChosen] = useState<string | undefined>(undefined)

  const path = chosen ?? range?.file ?? available[0] ?? 'workflow.ts'
  const file = fileOf(index, path)
  const lines = useMemo(() => (file === undefined ? [] : tokenizeLines(file.text)), [file])

  const marked = range !== undefined && range.file === path
  const scroller = useRef<HTMLDivElement>(null)
  const anchor = useRef<HTMLDivElement>(null)

  // Selecting a node moves the view to it, but a reader who then picks a different file is not dragged back.
  useEffect(() => setChosen(undefined), [nodeId])

  useEffect(() => {
    if (!marked) return
    anchor.current?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [marked, path, range?.from])

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 border-b border-edge px-3 py-1">
        {available.map((candidate) => (
          <button
            key={candidate}
            type="button"
            className={`silkscreen px-2 py-1 ${candidate === path ? 'text-ink' : 'hover:text-ink'}`}
            onClick={() => setChosen(candidate)}
          >
            {candidate}
          </button>
        ))}
        <span className="silkscreen ml-auto">
          {marked ? `${nodeId} · lines ${range?.from}–${range?.to}` : 'examples/src'}
        </span>
      </div>

      <div ref={scroller} className="min-h-0 flex-1 overflow-auto px-3 py-2">
        <pre className="text-micro leading-relaxed">
          {lines.map((tokens, index) => {
            const number = index + 1
            const inRange = marked && range !== undefined && number >= range.from && number <= range.to
            return (
              <div
                key={number}
                ref={inRange && number === range?.from ? anchor : undefined}
                className={`flex gap-3 ${inRange ? 'bg-ink/10' : ''}`}
              >
                <span
                  className={`w-8 shrink-0 text-right select-none ${inRange ? 'text-ink' : 'text-dim/50'}`}
                >
                  {number}
                </span>
                <span className={inRange ? '' : 'opacity-60'}>
                  <Line tokens={tokens} />
                </span>
              </div>
            )
          })}
        </pre>
      </div>
    </div>
  )
}

const GUTTER: Readonly<Record<string, string>> = {
  added: 'text-satisfied',
  removed: 'text-violated',
}

const ROW: Readonly<Record<string, string>> = {
  added: 'bg-satisfied/10',
  removed: 'bg-violated/10',
}

/**
 * What changes in code a reader already has.
 *
 * The claim the library makes is that guarding a run is a wrapper, not a rewrite, and a diff is the only honest way to say
 * that: the unmarked lines are the ones that were already there. A test asserts every unmarked and added line appears in
 * the scenario source, so the diff cannot flatter itself.
 */
export function IntegrationView({ definition }: { definition: Definition }) {
  return (
    <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
      <p className="mb-2 text-micro text-dim">
        {definition.kind === 'workflow'
          ? 'Your workflow, and the lines that put a monitor in front of it. The steps themselves are untouched.'
          : 'Your agent, and the lines that put a monitor in front of its tools. The agent is handed the same tools it always had.'}
      </p>
      <pre className="text-micro leading-relaxed">
        {definition.integration.map((line: IntegrationLine, index) => (
          <div key={index} className={`flex gap-3 ${line.kind === undefined ? '' : ROW[line.kind]}`}>
            <span className={`w-3 shrink-0 select-none ${line.kind === undefined ? 'text-dim/40' : GUTTER[line.kind]}`}>
              {line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}
            </span>
            <span className={line.kind === 'removed' ? 'text-dim line-through' : ''}>
              <Line tokens={tokenizeLines(line.text)[0] ?? []} />
            </span>
          </div>
        ))}
      </pre>
    </div>
  )
}
