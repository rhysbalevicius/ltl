import { ArtifactError, parseSummary, parseTrace, parseVerdicts } from './artifact.js'
import type { LoadedTrace, Summary, TraceEvent } from './artifact.js'
import { parseScenarios } from './scenario.js'
import type { Scenarios } from './scenario.js'

/**
 * Resolves an artifact directory against the base the bundle was built for.
 *
 * A bare relative path reads differently on `/demo` and `/demo/`, which is the difference between the standalone harness and
 * a page on a site mounted under a path. Anchoring on the build's own base leaves nothing to the trailing slash.
 */
export function artifactBase(directory: string): string {
  if (/^(?:[a-z]+:)?\/\//i.test(directory) || directory.startsWith('/')) {
    return directory.endsWith('/') ? directory : `${directory}/`
  }
  const base = import.meta.env.BASE_URL
  const root = base.endsWith('/') ? base : `${base}/`
  return `${root}${directory.replace(/^\.?\//, '')}/`.replace(/\/+$/, '/')
}

/**
 * A live-server endpoint, anchored the same way.
 *
 * The live server is a sibling of the page the bundle was built for, not of whatever URL the reader happens to be on — so a
 * bare `api/health` probed `/start/stopping-a-call/api/health` from a guide that embedded the demo. The answer was a 404 and
 * the demo reads a failed probe as "no live server", which is the right conclusion from the wrong question.
 */
export function apiUrl(path: string): string {
  const base = import.meta.env.BASE_URL
  const root = base.endsWith('/') ? base : `${base}/`
  return `${root}${path.replace(/^\.?\//, '')}`
}

/** Everything the demo replays: the checker's own artifacts, plus the definitions the runs moved through. */
export type Corpus = {
  label: string
  summary: Summary
  scenarios: Scenarios
  traces: readonly LoadedTrace[]
}

async function fetchText(url: string): Promise<string | undefined> {
  const response = await fetch(url)
  if (!response.ok) return undefined
  return response.text()
}

/**
 * Reads a recorded trace if one is really there.
 *
 * Static hosts commonly answer a missing path with the application's own index page and a 200, so a successful fetch proves
 * nothing. Anything that does not parse as a trace is treated as absent rather than as a broken artifact.
 */
function traceOrNothing(text: string | undefined, label: string): TraceEvent[] | undefined {
  if (text === undefined) return undefined
  try {
    const events = parseTrace(text, label)
    return events.length === 0 ? undefined : events
  } catch {
    return undefined
  }
}

async function json(url: string, what: string): Promise<unknown> {
  const text = await fetchText(url)
  if (text === undefined) throw new ArtifactError(`no ${what} at ${url}`)
  try {
    return JSON.parse(text)
  } catch {
    throw new ArtifactError(`${url} did not come back as JSON; check the path`)
  }
}

/**
 * Loads a corpus from a directory the browser can reach.
 *
 * The summary is the checker's real output, unmodified — the same file `ltl check --out` writes in CI. The scenarios
 * document is the demo's own, and carries what a verdict artifact has no business carrying: the shape of the thing that ran.
 */
export async function loadCorpus(directory: string): Promise<Corpus> {
  const base = artifactBase(directory)

  const [summaryDocument, scenariosDocument] = await Promise.all([
    json(`${base}summary.json`, 'summary.json'),
    json(`${base}scenarios.json`, 'scenarios.json'),
  ])

  const summary = parseSummary(summaryDocument)
  const scenarios = parseScenarios(scenariosDocument)

  const traces = await Promise.all(
    summary.traces.map(async (entry): Promise<LoadedTrace> => {
      const verdictsText = await fetchText(`${base}${entry.verdicts}`)
      if (verdictsText === undefined) throw new ArtifactError(`${entry.id}: no verdict stream at ${entry.verdicts}`)
      const loaded: LoadedTrace = { entry, verdicts: parseVerdicts(verdictsText, entry.verdicts) }
      const events = traceOrNothing(await fetchText(`${base}${entry.id}.jsonl`), `${entry.id}.jsonl`)
      return events === undefined ? loaded : { ...loaded, events }
    }),
  )

  const name = base.slice(0, -1)
  return { label: name.slice(name.lastIndexOf('/') + 1) || 'artifacts', summary, scenarios, traces }
}

export type ViewRoute = { mode: 'replay'; run: string | undefined } | { mode: 'live'; definition: string }

/** The address of what is on screen, so a violating run can be linked to and the back button works. */
export function routeFromHash(hash: string): ViewRoute {
  const [mode, id] = hash.replace(/^#\/?/, '').split('/')
  if (mode === 'live' && id !== undefined && id !== '') return { mode: 'live', definition: decodeURIComponent(id) }
  return { mode: 'replay', run: id === undefined || id === '' ? undefined : decodeURIComponent(id) }
}

export function hashFor(route: ViewRoute): string {
  if (route.mode === 'live') return `#/live/${encodeURIComponent(route.definition)}`
  return route.run === undefined ? '#/replay' : `#/replay/${encodeURIComponent(route.run)}`
}

/** The artifact directory a link asked for, so a CI job can point the demo at its own output. */
export function directoryFromSearch(search: string): string | undefined {
  const value = new URLSearchParams(search).get('artifacts')
  return value === null || value === '' ? undefined : value
}
