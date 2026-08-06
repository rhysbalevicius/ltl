import type { AddressInfo } from 'node:net'
import process from 'node:process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDemoServer } from '../src/server.js'
import { SPEC } from '../src/rules.js'
import { runWorkflow } from '../src/workflow.js'

const server = createDemoServer()
let origin = ''

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
  })
})

/** Reads server-sent frames until the stream closes or `stop` says it has seen enough. */
async function collect(url: string, stop: (types: string[]) => boolean): Promise<Record<string, unknown>[]> {
  const response = await fetch(url)
  const reader = response.body?.getReader()
  if (reader === undefined) return []

  const frames: Record<string, unknown>[] = []
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const parts = buffer.split('\n\n')
    buffer = parts.pop() ?? ''
    for (const part of parts) {
      const line = part.trim().replace(/^data: /, '')
      if (line !== '') frames.push(JSON.parse(line) as Record<string, unknown>)
    }
    if (stop(frames.map((frame) => String(frame['type'])))) {
      await reader.cancel()
      break
    }
  }
  return frames
}

describe('what the live server says about itself', () => {
  it('reports whether it can reach a model, and names the variable when it cannot', async () => {
    const health = (await (await fetch(`${origin}/api/health`)).json()) as { live: boolean; reason?: string }
    if (health.live) {
      expect(health.reason).toBeUndefined()
    } else {
      expect(health.reason).toContain('API_KEY')
    }
  })

  it('publishes the same definitions the recorder writes', async () => {
    const body = (await (await fetch(`${origin}/api/scenarios`)).json()) as { definitions: { id: string }[] }
    expect(body.definitions.map((definition) => definition.id).sort()).toEqual([
      'incident-response',
      'oncall-responder',
    ])
  })

  it('refuses a route it does not have', async () => {
    expect((await fetch(`${origin}/api/nothing`)).status).toBe(404)
  })

  it('refuses to resume a run that nobody is waiting on', async () => {
    const response = await fetch(`${origin}/api/runs/ghost/resume`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proceed: true }),
    })
    expect(response.status).toBe(409)
  })
})

describe('starting a live run', () => {
  it('turns a missing key into a plain refusal rather than a broken stream', async () => {
    if (process.env['ANTHROPIC_API_KEY'] !== undefined) return
    const response = await fetch(`${origin}/api/runs?definition=incident-response`)
    expect(response.status).toBe(503)
    expect(((await response.json()) as { error: string }).error).toContain('ANTHROPIC_API_KEY')
  })

  it('opens with the run id, so the browser knows what to resume', async () => {
    if (process.env['ANTHROPIC_API_KEY'] === undefined) return
    const frames = await collect(`${origin}/api/runs?definition=oncall-responder`, (types) => types.length >= 1)
    expect(frames[0]?.['type']).toBe('hello')
    expect(String(frames[0]?.['runId'])).toMatch(/^live-/)
  })
})

describe('an approval that arrives from outside the process', () => {
  it('resumes the run on an answer, and the step runs', async () => {
    const asked: string[] = []
    const run = await runWorkflow(SPEC, 'test-remote-approval', {
      decide: async (detail) => {
        asked.push(detail.message)
        return 'approve'
      },
    })

    expect(asked[0]).toContain('HITL-01')
    expect(run.incident.restarts).toBe(1)
    expect(run.outcome).toBe('completed')
  })

  it('bails naming the rule when the answer is no', async () => {
    const run = await runWorkflow(SPEC, 'test-remote-decline', { decide: async () => 'decline' })

    expect(run.incident.restarts).toBe(0)
    expect(run.transcript.at(-1)).toContain('HITL-01')
  })
})
