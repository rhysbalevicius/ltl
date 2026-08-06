import { ReactFlowProvider } from '@xyflow/react'
import { IntegrationView, SourceView } from './Code.js'
import { loadSource } from './source.js'
import type { SourceIndex } from './source.js'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArtifactError } from './artifact.js'
import { Graph } from './Graph.js'
import { Inspector } from './Inspector.js'
import { extentOf } from './layout.js'
import { useLiveHealth, useLiveRun } from './live.js'
import { directoryFromSearch, hashFor, loadCorpus, routeFromHash } from './load.js'
import type { Corpus, ViewRoute } from './load.js'
import { Rules } from './Rules.js'
import { Runs } from './Runs.js'
import { runStateAt } from './runState.js'
import type { Session } from './session.js'
import { definitionOf, ScenarioError } from './scenario.js'
import { lanesForSession } from './status.js'
import { nodesNamedBy } from './subjects.js'
import { Transport } from './Transport.js'

const DEMO = 'demo'
const FRAME_MS = 550

/**
 * Widths below which a panel costs more than it earns.
 *
 * Measured from what is left over rather than guessed: the two rails are 16rem each, so under `RAILS` the graph is left
 * with less room than the definition it has to draw, and on a phone it was left with none at all. `BESIDE` is the same
 * arithmetic for the single readout an embedded instance carries.
 */
const RAILS = 900
const BESIDE = 640

/** The demo's own width, which is what its layout depends on — not the window's, since it can be embedded in a column. */
function useMeasuredWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const frame = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)

  useLayoutEffect(() => {
    const element = frame.current
    if (element === null) return
    const measure = () => setWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return [frame, width]
}

export type DemoProps = {
  /** Artifact directory, resolved against the site's base. Defaults to the demo corpus. */
  artifacts?: string
  /** Open on this recorded run rather than the first one. */
  run?: string
  /** Open on this event rather than on the first one a rule broke at. */
  seq?: number
  /**
   * Drop the rails, the navigation and the global key bindings.
   *
   * An instance embedded in a page is illustrating one moment, not offering a workbench: it should not own the address bar,
   * and two of them on one page must not fight over the arrow keys.
   */
  compact?: boolean
}

function messageOf(error: unknown): string {
  if (error instanceof ArtifactError || error instanceof ScenarioError) return error.message
  return error instanceof Error ? error.message : String(error)
}

/** A recorded run, assembled into the same shape a live one arrives in. */
function replaySession(corpus: Corpus, runId: string): Session | undefined {
  const entry = corpus.scenarios.runs.find((run) => run.id === runId)
  const trace = corpus.traces.find((candidate) => candidate.entry.id === runId)
  if (entry === undefined || trace === undefined) return undefined
  return {
    mode: 'replay',
    runId,
    definitionId: entry.definition,
    description: entry.description,
    events: trace.events ?? [],
    verdicts: trace.verdicts,
    refusals: entry.refused,
    status: 'done',
    outcome: trace.entry.outcome,
  }
}

export function App({ artifacts, run, seq: openAt, compact = false }: DemoProps = {}) {
  const [corpus, setCorpus] = useState<Corpus | undefined>(undefined)
  const [problem, setProblem] = useState<string | undefined>(undefined)
  const [route, setRoute] = useState<ViewRoute>(() =>
    compact ? { mode: 'replay', run } : routeFromHash(window.location.hash),
  )
  const [seq, setSeq] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [focusedRule, setFocusedRule] = useState<string | undefined>(undefined)
  const [pinnedRule, setPinnedRule] = useState<string | undefined>(undefined)
  const [picked, setPicked] = useState<string | undefined>(undefined)
  const [frame, width] = useMeasuredWidth()
  // Nothing is measured on the first pass, so start with the rails down: appearing is a cheaper mistake than reflowing.
  const cramped = width < RAILS
  const [rails, setRails] = useState(false)
  const [tab, setTab] = useState<'event' | 'definition' | 'guard'>('event')
  const [source, setSource] = useState<SourceIndex | undefined>(undefined)
  const [sourceProblem, setSourceProblem] = useState<string | undefined>(undefined)

  const health = useLiveHealth(!compact)
  const live = useLiveRun()

  // Re-derived when the width crosses the threshold rather than on every resize, so a reader who opened the rails on a
  // narrow screen keeps them until the screen stops being narrow.
  useEffect(() => setRails(!compact && !cramped), [compact, cramped])

  useEffect(() => {
    if (compact) return
    const onHash = () => setRoute(routeFromHash(window.location.hash))
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [compact])

  useEffect(() => {
    loadCorpus(artifacts ?? directoryFromSearch(window.location.search) ?? DEMO)
      .then(setCorpus)
      .catch((error: unknown) => setProblem(messageOf(error)))
  }, [artifacts])

  // The source is a third of the artifacts and is wanted by a minority of visits, so it arrives when it is first asked for.
  useEffect(() => {
    if (tab === 'event' || source !== undefined || sourceProblem !== undefined) return
    loadSource(artifacts ?? directoryFromSearch(window.location.search) ?? DEMO)
      .then(setSource)
      .catch((error: unknown) => setSourceProblem(messageOf(error)))
  }, [artifacts, source, sourceProblem, tab])

  const go = useCallback(
    (next: ViewRoute) => {
      if (!compact) window.location.hash = hashFor(next)
      setRoute(next)
    },
    [compact],
  )

  const session: Session | undefined = useMemo(() => {
    if (route.mode === 'live') return live.session
    if (corpus === undefined) return undefined
    const runId = route.run ?? corpus.scenarios.runs[0]?.id
    return runId === undefined ? undefined : replaySession(corpus, runId)
  }, [corpus, live.session, route])

  const definition = useMemo(
    () =>
      corpus === undefined || session === undefined ? undefined : definitionOf(corpus.scenarios, session.definitionId),
    [corpus, session],
  )

  const lastSeq = Math.max(0, (session?.events.length ?? 0) - 1)

  // A replay opens on the moment worth looking at; a live run stays at its own leading edge.
  useEffect(() => {
    if (session === undefined) return
    if (session.mode === 'live') {
      setSeq(Math.max(0, session.events.length - 1))
      return
    }
    if (openAt !== undefined) {
      setSeq(Math.min(openAt, Math.max(0, session.events.length - 1)))
      setPlaying(false)
      return
    }
    const cause = session.verdicts.find((verdict) => verdict.cause !== undefined)
    setSeq(cause?.seq ?? 0)
    setPlaying(false)
  }, [openAt, session?.mode, session?.runId, session?.events.length])

  useEffect(() => {
    if (!playing) return
    if (seq >= lastSeq) {
      setPlaying(false)
      return
    }
    const timer = window.setTimeout(() => setSeq((current) => Math.min(lastSeq, current + 1)), FRAME_MS)
    return () => window.clearTimeout(timer)
  }, [lastSeq, playing, seq])

  const move = useCallback(
    (delta: number) => setSeq((current) => Math.min(lastSeq, Math.max(0, current + delta))),
    [lastSeq],
  )

  useEffect(() => {
    if (compact) return
    const onKey = (nativeEvent: KeyboardEvent) => {
      if (nativeEvent.key === 'ArrowRight') move(1)
      else if (nativeEvent.key === 'ArrowLeft') move(-1)
      else if (nativeEvent.key === 'Home') setSeq(0)
      else if (nativeEvent.key === 'End') setSeq(lastSeq)
      else if (nativeEvent.key === ' ') setPlaying((current) => !current)
      else return
      nativeEvent.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compact, lastSeq, move])

  const rules = corpus?.summary.rules ?? []
  const lanes = useMemo(
    () => (session === undefined ? [] : lanesForSession(rules, session)),
    [rules, session],
  )

  const state = useMemo(
    () =>
      definition === undefined || session === undefined
        ? undefined
        : runStateAt(definition, session.events, session.refusals, seq),
    [definition, seq, session],
  )

  const flagged = useMemo(() => {
    const byNode = new Map<string, string[]>()
    if (definition === undefined) return byNode
    for (const [index, lane] of lanes.entries()) {
      const cause = lane.cause
      const entry = rules[index]
      if (cause === undefined || entry === undefined || cause.seq > seq) continue
      for (const nodeId of nodesNamedBy(definition, entry)) {
        const named = cause.cause?.event.name
        if (named !== undefined) {
          const node = definition.nodes.find((candidate) => candidate.id === nodeId)
          if (node?.stepId !== named && node?.toolId !== named) continue
        }
        byNode.set(nodeId, [...(byNode.get(nodeId) ?? []), entry.id])
      }
    }
    return byNode
  }, [definition, lanes, rules, seq])

  const spotlight = useMemo(() => {
    const ruleId = focusedRule ?? pinnedRule
    if (definition === undefined || ruleId === undefined) return undefined
    const entry = rules.find((rule) => rule.id === ruleId)
    return entry === undefined ? undefined : nodesNamedBy(definition, entry)
  }, [definition, focusedRule, pinnedRule, rules])

  const focusNode = picked ?? state?.focus

  // An embedded instance sets its readout beside a definition that is taller than it is wide and below one that is not,
  // because the room a graph does not need in one axis is exactly the room the reading of it should take.
  const beside = useMemo(() => {
    if (!compact || definition === undefined || width < BESIDE) return false
    const extent = extentOf(definition)
    return extent.height > extent.width
  }, [compact, definition, width])
  const shown = compact ? 'event' : tab

  return (
    <div ref={frame} className="ltl-demo flex h-full flex-col">
      {compact ? (
        <header className="flex shrink-0 items-baseline gap-3 border-b border-edge px-3 py-1">
          <span className="silkscreen">ltl</span>
          <span className="text-read leading-none">{definition?.label ?? corpus?.label ?? '—'}</span>
          {session !== undefined && (
            <span className="silkscreen ml-auto truncate">
              {session.runId} · {session.events.length} events · {session.outcome ?? session.status}
            </span>
          )}
        </header>
      ) : (
      <header className="flex shrink-0 flex-wrap items-stretch gap-x-4 gap-y-1 border-b border-edge px-4 py-2">
        <div className="flex flex-col justify-center border-l-2 border-ink pl-3">
          <span className="silkscreen">ltl</span>
          <span className="text-read leading-tight">{definition?.label ?? corpus?.label ?? '—'}</span>
        </div>

        {session !== undefined && (
          <div className="flex min-w-0 flex-col justify-center gap-[2px]">
            <span className="truncate text-title leading-none">{session.runId}</span>
            <span className="silkscreen truncate">
              {session.mode} · {session.events.length} events · {session.outcome ?? session.status}
            </span>
          </div>
        )}

        <nav className="ml-auto flex items-center gap-1">
          {compact ? null : (
          <button
            type="button"
            className="silkscreen mr-3 border border-edge px-3 py-1 hover:text-ink"
            title="give the graph the whole width"
            onClick={() => setRails((current) => !current)}
          >
            {rails ? 'hide panels' : 'show panels'}
          </button>
          )}
          {compact || cramped ? null : (
          <>
          <button
            type="button"
            className={`silkscreen px-3 py-1 ${route.mode === 'replay' ? 'bg-ink text-panel' : 'hover:text-ink'}`}
            onClick={() => go({ mode: 'replay', run: undefined })}
          >
            replay
          </button>
          {(corpus?.scenarios.definitions ?? []).map((candidate) => (
            <button
              key={candidate.id}
              type="button"
              className={`silkscreen px-3 py-1 disabled:opacity-30 ${
                route.mode === 'live' && route.definition === candidate.id ? 'bg-ink text-panel' : 'hover:text-ink'
              }`}
              disabled={health?.live !== true}
              title={health?.live === true ? `run ${candidate.label} against ${health.model ?? 'a model'}` : health?.reason}
              onClick={() => {
                go({ mode: 'live', definition: candidate.id })
                live.start(candidate.id)
              }}
            >
              live · {candidate.label}
            </button>
          ))}
          </>
          )}
        </nav>
      </header>
      )}

      {problem !== undefined && (
        <div className="shrink-0 border-b border-violated/40 bg-violated/10 px-4 py-2 text-read text-violated">
          {problem}
        </div>
      )}

      {health !== undefined && health.live !== true && route.mode === 'live' && (
        <div className="shrink-0 border-b border-edge bg-rail px-4 py-2 text-read text-dim">{health.reason}</div>
      )}

      {corpus === undefined ? (
        <div className="flex flex-1 items-center justify-center">
          <p className="silkscreen">{problem === undefined ? 'loading artifacts' : 'no artifacts loaded'}</p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {route.mode === 'replay' && rails && (
            <Runs
              summary={corpus.summary}
              scenarios={corpus.scenarios}
              {...(session === undefined ? {} : { selected: session.runId })}
              onSelect={(runId) => {
                setPicked(undefined)
                go({ mode: 'replay', run: runId })
              }}
            />
          )}

          <div className="flex min-w-0 flex-1 flex-col">
            {definition === undefined || session === undefined || state === undefined ? (
              <div className="flex flex-1 items-center justify-center">
                <p className="silkscreen">
                  {route.mode === 'live' ? 'no live run yet' : 'pick a run'}
                </p>
              </div>
            ) : (
              <div className={`flex min-h-0 flex-1 ${beside ? '' : 'flex-col'}`}>
                <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <ReactFlowProvider key={`${session.runId}-${definition.id}`}>
                    <Graph
                      definition={definition}
                      state={state}
                      flagged={flagged}
                      {...(spotlight === undefined ? {} : { spotlight })}
                      compact={compact}
                      {...(focusNode === undefined ? {} : { focus: focusNode })}
                      onSelect={setPicked}
                    />
                  </ReactFlowProvider>

                  <Transport
                    session={session}
                    lanes={lanes}
                    seq={seq}
                    playing={playing}
                    onSeq={(next) => {
                      setPicked(undefined)
                      setSeq(Math.min(lastSeq, Math.max(0, next)))
                    }}
                    onPlay={setPlaying}
                  />
                </div>

                <section
                  className={`flex shrink-0 flex-col border-edge bg-rail/40 ${
                    beside
                      ? 'w-64 border-l'
                      : compact
                        ? // Below rather than beside, the readout has to hold two columns in one narrow width, so it is
                          // given the room a wrapped line actually takes rather than the room a wide one would have.
                          `${width < BESIDE ? 'h-40' : 'h-28'} border-t`
                        : `border-t transition-[height] ${tab === 'event' ? 'h-40' : 'h-80'}`
                  }`}
                >
                  {compact ? null : (
                  <div className="flex shrink-0 items-center gap-1 border-b border-edge px-3 py-1">
                    {(
                      [
                        ['event', 'event'],
                        ['definition', focusNode === undefined ? 'the code' : `the code · ${focusNode}`],
                        ['guard', 'what the guard added'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={`silkscreen px-2 py-1 ${tab === id ? 'text-ink' : 'hover:text-ink'}`}
                        onClick={() => setTab(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  )}

                  {shown === 'event' && (
                    <Inspector
                      definition={definition}
                      session={session}
                      seq={seq}
                      stacked={beside}
                      {...(focusNode === undefined ? {} : { nodeId: focusNode })}
                      {...(focusNode === undefined ? {} : { run: state.nodes.get(focusNode) })}
                      {...(session.mode === 'live' ? { onAnswer: live.answer } : {})}
                    />
                  )}

                  {shown === 'guard' && <IntegrationView definition={definition} />}

                  {shown === 'definition' &&
                    (source === undefined ? (
                      <div className="flex flex-1 items-center justify-center">
                        <p className="silkscreen">{sourceProblem ?? 'loading the source'}</p>
                      </div>
                    ) : (
                      <SourceView
                        index={source}
                        definition={definition}
                        {...(focusNode === undefined ? {} : { nodeId: focusNode })}
                      />
                    ))}
                </section>
              </div>
            )}
          </div>

          {rails && (
          <Rules
            rules={rules}
            lanes={lanes}
            seq={seq}
            {...(focusedRule === undefined ? {} : { focused: focusedRule })}
            {...(pinnedRule === undefined ? {} : { pinned: pinnedRule })}
            onFocus={setFocusedRule}
            onPin={setPinnedRule}
          />
          )}
        </div>
      )}
    </div>
  )
}
