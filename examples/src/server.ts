import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import type { TraceEvent, VerdictEvent } from '@rhysbalevicius/ltl-core'
import { violationMessage } from '@rhysbalevicius/ltl-mastra'
import type { GuardDecision } from '@rhysbalevicius/ltl-mastra'
import { DEFINITIONS, INCIDENT_RESPONSE, ONCALL_RESPONDER } from './definition.js'
import { classifyWithModel, hasModel, MODEL, modelKeyVar, runLiveAgent } from './responder.js'
import { SPEC } from './rules.js'
import { runWorkflow } from './workflow.js'
import type { WorkflowDecision } from './workflow.js'

const PORT = Number(process.env['LTL_DEMO_PORT'] ?? 8787)

type Message =
  | { type: 'hello'; runId: string }
  | { type: 'event'; event: TraceEvent }
  | { type: 'verdict'; verdicts: readonly VerdictEvent[] }
  | { type: 'refusal'; refusal: Refusal }
  | { type: 'suspend'; message: string; ruleIds: string[] }
  | { type: 'resumed' }
  | { type: 'done'; outcome: string }
  | { type: 'error'; message: string }

type Refusal = {
  seq: number
  action: string
  kind: string
  name?: string
  ruleIds: string[]
  message: string
}

/** A run the browser is watching, and the answer it still owes when a rule has paused the run. */
type Live = {
  send: (message: Message) => void
  answer?: (decision: WorkflowDecision) => void
}

const runs = new Map<string, Live>()

function refusalOf(decision: GuardDecision): Refusal {
  return {
    seq: decision.event.seq,
    action: decision.action,
    kind: decision.event.kind,
    ...(decision.event.name === undefined ? {} : { name: decision.event.name }),
    ruleIds: decision.violations.map((violation) => violation.rule.id),
    message: violationMessage(decision.violations),
  }
}

function json(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'content-length': Buffer.byteLength(text),
  })
  response.end(text)
}

function openStream(response: ServerResponse): (message: Message) => void {
  response.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'access-control-allow-origin': '*',
    // Nothing between the browser and this process should buffer a stream whose whole point is arriving as it happens.
    'x-accel-buffering': 'no',
  })
  return (message) => response.write(`data: ${JSON.stringify(message)}\n\n`)
}

async function body(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return {}
  }
}

/**
 * Runs one definition live and narrates it down the stream.
 *
 * Everything the browser is told comes from the guard and the monitor, in the order they produced it — the same events the
 * recorder writes to JSONL and the same verdicts the checker reads back. Live and replay are the same pictures because they
 * are the same data.
 */
async function start(definitionId: string, runId: string, send: (message: Message) => void): Promise<void> {
  const onEvent = (event: TraceEvent) => send({ type: 'event', event })
  const onVerdicts = (verdicts: readonly VerdictEvent[]) => {
    if (verdicts.length > 0) send({ type: 'verdict', verdicts })
  }
  const onDecision = (decision: GuardDecision) => {
    if (decision.action !== 'observe') send({ type: 'refusal', refusal: refusalOf(decision) })
  }

  send({ type: 'hello', runId })

  if (definitionId === ONCALL_RESPONDER.id) {
    await runLiveAgent(SPEC, { runId, onEvent, onDecision, onVerdicts })
    send({ type: 'done', outcome: 'completed' })
    return
  }

  if (definitionId !== INCIDENT_RESPONSE.id) {
    send({ type: 'error', message: `no definition named '${definitionId}'` })
    return
  }

  const run = await runWorkflow(SPEC, runId, {
    classify: classifyWithModel,
    onEvent,
    onVerdict: onVerdicts,
    onDecision,
    decide: (detail) =>
      new Promise<WorkflowDecision>((resolve) => {
        send({
          type: 'suspend',
          message: detail.message,
          ruleIds: detail.violations.map((violation) => violation.ruleId ?? '').filter((id) => id !== ''),
        })
        const live = runs.get(runId)
        if (live !== undefined) {
          live.answer = (decision) => {
            live.answer = undefined
            send({ type: 'resumed' })
            resolve(decision)
          }
        }
      }),
  })

  send({ type: 'done', outcome: run.outcome ?? 'canceled' })
}

/** The routes, as a server a test can start on an ephemeral port and a script can start on a fixed one. */
export function createDemoServer() {
  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`)

    if (request.method === 'OPTIONS') {
      response.writeHead(204, {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-allow-headers': 'content-type',
      })
      response.end()
      return
    }

    if (url.pathname === '/api/health') {
      const live = hasModel()
      json(response, 200, {
        live,
        ...(live ? { model: MODEL } : { reason: `live mode needs ${modelKeyVar()} set on the demo server` }),
      })
      return
    }

    if (url.pathname === '/api/scenarios') {
      json(response, 200, { definitions: DEFINITIONS, rules: SPEC.rules.map((rule) => rule.id) })
      return
    }

    const resume = /^\/api\/runs\/([^/]+)\/resume$/.exec(url.pathname)
    if (resume !== null && request.method === 'POST') {
      const live = runs.get(decodeURIComponent(resume[1] ?? ''))
      if (live?.answer === undefined) {
        json(response, 409, { error: 'that run is not waiting for anyone' })
        return
      }
      void body(request).then((payload) => {
        const proceed = (payload as { proceed?: unknown }).proceed === true
        live.answer?.(proceed ? 'approve' : 'decline')
        json(response, 200, { ok: true })
      })
      return
    }

    if (url.pathname === '/api/runs') {
      if (!hasModel()) {
        json(response, 503, { error: `live mode needs ${modelKeyVar()} set on the demo server` })
        return
      }
      const definitionId = url.searchParams.get('definition') ?? INCIDENT_RESPONSE.id
      const runId = `live-${randomUUID().slice(0, 8)}`
      const send = openStream(response)
      runs.set(runId, { send })

      request.on('close', () => runs.delete(runId))

      void start(definitionId, runId, send)
        .catch((error: unknown) => {
          send({ type: 'error', message: error instanceof Error ? error.message : String(error) })
        })
        .finally(() => {
          runs.delete(runId)
          response.end()
        })
      return
    }

    json(response, 404, { error: 'no such route' })
  })
}

if (import.meta.url === `file://${process.argv[1]}`) {
  createDemoServer().listen(PORT, () => {
    const ready = hasModel() ? `model ${MODEL}` : `${modelKeyVar()} is not set — the demo will offer replay only`
    process.stdout.write(`ltl demo server on http://127.0.0.1:${PORT} · ${ready}\n`)
  })
}
