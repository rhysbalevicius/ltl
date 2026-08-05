import { ReactFlowProvider } from '@xyflow/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { ArtifactError } from './artifact.js'
import type { LoadedTrace } from './artifact.js'
import { lanesFor, tallyOf } from './lanes.js'
import { directoryFromSearch, hashFor, loadFromFiles, loadFromUrl, readAll, routeFromHash } from './load.js'
import type { Source, ViewRoute } from './load.js'
import { Matrix } from './Matrix.js'
import { Timeline } from './Timeline.js'

const SAMPLE = 'sample'

function messageOf(error: unknown): string {
  if (error instanceof ArtifactError) return error.message
  return error instanceof Error ? error.message : String(error)
}

export function App() {
  const [source, setSource] = useState<Source | undefined>(undefined)
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const [route, setRoute] = useState<ViewRoute>(() => routeFromHash(window.location.hash))
  const [dropping, setDropping] = useState(false)
  const picker = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onHash = () => setRoute(routeFromHash(window.location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  useEffect(() => {
    const directory = directoryFromSearch(window.location.search) ?? SAMPLE
    loadFromUrl(directory)
      .then(setSource)
      .catch((error: unknown) => setProblem(messageOf(error)))
  }, [])

  const go = useCallback((next: ViewRoute) => {
    window.location.hash = hashFor(next)
    setRoute(next)
  }, [])

  const accept = useCallback(async (files: readonly File[]) => {
    try {
      setSource(loadFromFiles(await readAll(files)))
      setProblem(undefined)
    } catch (error: unknown) {
      setProblem(messageOf(error))
    }
  }, [])

  const onDrop = useCallback(
    (drop: DragEvent) => {
      drop.preventDefault()
      setDropping(false)
      void accept([...drop.dataTransfer.files])
    },
    [accept],
  )

  const traces = source?.artifacts.traces ?? []
  const current: LoadedTrace | undefined =
    route.view === 'timeline'
      ? (traces.find((trace) => trace.entry.id === route.trace) ?? traces[0])
      : undefined

  const tally =
    source !== undefined && current !== undefined ? tallyOf(lanesFor(source.artifacts.summary, current)) : []

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(over) => {
        over.preventDefault()
        setDropping(true)
      }}
      onDragLeave={() => setDropping(false)}
      onDrop={onDrop}
    >
      <header className="flex shrink-0 items-stretch gap-4 border-b border-edge px-4 py-2">
        <div className="flex flex-col justify-center border-l-2 border-ink pl-3">
          <span className="silkscreen">ltl</span>
          <span className="text-read leading-tight">{source?.label ?? '—'}</span>
        </div>

        {current !== undefined && (
          <div className="flex flex-col justify-center gap-[2px]">
            <span className="text-title leading-none">{current.entry.id}</span>
            <span className="silkscreen">
              {current.entry.runId} · {current.entry.events} events · {current.entry.outcome}
              {tally
                .filter((entry) => entry.status !== 'satisfied')
                .map((entry) => ` · ${entry.count} ${entry.status}`)
                .join('')}
            </span>
          </div>
        )}

        <nav className="ml-auto flex items-center gap-1">
          {traces.length > 0 && route.view === 'timeline' && (
            <select
              className="mr-3 border border-edge bg-rail px-2 py-1 text-read text-ink"
              value={current?.entry.id ?? ''}
              onChange={(change) => go({ view: 'timeline', trace: change.target.value })}
            >
              {traces.map((trace) => (
                <option key={trace.entry.id} value={trace.entry.id}>
                  {trace.entry.id}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className={`silkscreen px-3 py-1 ${route.view === 'timeline' ? 'bg-ink text-panel' : 'hover:text-ink'}`}
            onClick={() => go({ view: 'timeline', trace: current?.entry.id })}
          >
            timeline
          </button>
          <button
            type="button"
            className={`silkscreen px-3 py-1 ${route.view === 'matrix' ? 'bg-ink text-panel' : 'hover:text-ink'}`}
            onClick={() => go({ view: 'matrix' })}
          >
            matrix
          </button>
          <button
            type="button"
            className="silkscreen ml-3 border border-edge px-3 py-1 hover:text-ink"
            onClick={() => picker.current?.click()}
          >
            open artifacts
          </button>
          <input
            ref={picker}
            type="file"
            multiple
            accept=".json,.jsonl"
            className="hidden"
            onChange={(change) => void accept([...(change.target.files ?? [])])}
          />
        </nav>
      </header>

      {problem !== undefined && (
        <div className="shrink-0 border-b border-violated/40 bg-violated/10 px-4 py-2 text-read text-violated">
          {problem} — drop a summary.json and its verdict streams, or open them above.
        </div>
      )}

      {source === undefined ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="silkscreen">{problem === undefined ? 'loading artifacts' : 'no artifacts loaded'}</p>
        </div>
      ) : route.view === 'matrix' ? (
        <Matrix summary={source.artifacts.summary} onOpen={(traceId) => go({ view: 'timeline', trace: traceId })} />
      ) : current === undefined ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="silkscreen">this run has no traces</p>
        </div>
      ) : (
        <ReactFlowProvider key={current.entry.id}>
          <Timeline summary={source.artifacts.summary} trace={current} />
        </ReactFlowProvider>
      )}

      {dropping && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center border-2 border-ink/60 bg-panel/80">
          <p className="silkscreen text-ink">release to load these artifacts</p>
        </div>
      )}
    </div>
  )
}
