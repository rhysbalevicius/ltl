import { ArtifactError, parseSummary, parseTrace, parseVerdicts } from './artifact.js'
import type { Artifacts, LoadedTrace, TraceEvent } from './artifact.js'

/** Where a set of artifacts came from, so the header can say what is on screen. */
export type Source = { label: string; artifacts: Artifacts }

function baseOf(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut < 0 ? path : path.slice(cut + 1)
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
 * nothing. The trace is optional enrichment, and anything that does not parse as one is treated as absent rather than as a
 * broken artifact — refusing to show a run because its trace file is missing would be the wrong trade entirely.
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

/**
 * Loads a set of artifacts from a directory the browser can reach.
 *
 * The summary names its own verdict streams, so it is the only path a caller has to know. Recorded traces are looked for
 * beside it and are optional: without them the timeline still has every verdict, and only the payload of an event that broke
 * nothing goes unshown.
 */
export async function loadFromUrl(directory: string): Promise<Source> {
  const base = directory.endsWith('/') ? directory : `${directory}/`
  const summaryText = await fetchText(`${base}summary.json`)
  if (summaryText === undefined) throw new ArtifactError(`no summary.json under ${directory}`)

  let document: unknown
  try {
    document = JSON.parse(summaryText)
  } catch {
    throw new ArtifactError(`${base}summary.json did not come back as JSON; check the path`)
  }
  const summary = parseSummary(document)

  const traces = await Promise.all(
    summary.traces.map(async (entry): Promise<LoadedTrace> => {
      const verdictsText = await fetchText(`${base}${entry.verdicts}`)
      if (verdictsText === undefined) throw new ArtifactError(`${entry.id}: no verdict stream at ${entry.verdicts}`)
      const loaded: LoadedTrace = {
        entry,
        verdicts: parseVerdicts(verdictsText, entry.verdicts),
      }
      const events = traceOrNothing(await fetchText(`${base}${entry.id}.jsonl`), `${entry.id}.jsonl`)
      return events === undefined ? loaded : { ...loaded, events }
    }),
  )

  return { label: baseOf(base.slice(0, -1)) || 'artifacts', artifacts: { summary, traces } }
}

/**
 * Assembles artifacts from files a person dropped or picked.
 *
 * A drop is whatever the person had selected, in whatever order the browser hands it over, so the set is indexed by name and
 * the summary decides what is actually wanted. Anything unmentioned is ignored rather than guessed at.
 */
export function loadFromFiles(files: ReadonlyMap<string, string>): Source {
  const summaryText = [...files.entries()].find(([name]) => baseOf(name) === 'summary.json')?.[1]
  if (summaryText === undefined) throw new ArtifactError('no summary.json in the dropped files')

  const summary = parseSummary(JSON.parse(summaryText))
  const byName = new Map([...files.entries()].map(([name, text]) => [baseOf(name), text]))

  const traces = summary.traces.map((entry): LoadedTrace => {
    const verdictsText = byName.get(baseOf(entry.verdicts))
    if (verdictsText === undefined) {
      throw new ArtifactError(`${entry.id}: ${baseOf(entry.verdicts)} was not among the dropped files`)
    }
    const loaded: LoadedTrace = { entry, verdicts: parseVerdicts(verdictsText, entry.verdicts) }
    const events = traceOrNothing(byName.get(`${entry.id}.jsonl`), `${entry.id}.jsonl`)
    return events === undefined ? loaded : { ...loaded, events }
  })

  return { label: 'dropped files', artifacts: { summary, traces } }
}

export async function readAll(files: readonly File[]): Promise<Map<string, string>> {
  const entries = await Promise.all(
    files
      .filter((file) => file.name.endsWith('.json') || file.name.endsWith('.jsonl'))
      .map(async (file) => [file.name, await file.text()] as const),
  )
  return new Map(entries)
}

export type ViewRoute =
  | { view: 'timeline'; trace: string | undefined }
  | { view: 'matrix' }

/** The address of what is on screen, so a red cell can be linked to and the back button works. */
export function routeFromHash(hash: string): ViewRoute {
  const clean = hash.replace(/^#\/?/, '')
  const [view, id] = clean.split('/')
  if (view === 'matrix') return { view: 'matrix' }
  return { view: 'timeline', trace: id === undefined || id === '' ? undefined : decodeURIComponent(id) }
}

export function hashFor(route: ViewRoute): string {
  if (route.view === 'matrix') return '#/matrix'
  return route.trace === undefined ? '#/timeline' : `#/timeline/${encodeURIComponent(route.trace)}`
}

/** The artifact directory a link asked for, so a CI job can point at its own output. */
export function directoryFromSearch(search: string): string | undefined {
  const value = new URLSearchParams(search).get('artifacts')
  return value === null || value === '' ? undefined : value
}
