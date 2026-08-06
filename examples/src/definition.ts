export type NodeKind = 'entry' | 'step' | 'tool' | 'decision' | 'terminal'

export type EdgeKind = 'sequence' | 'conditional' | 'loop'

export type DefinitionNode = {
  id: string
  label: string
  kind: NodeKind
  /** The workflow step this node is, where it is one — the name a `step.start` event carries. */
  stepId?: string
  /** The tool this node calls, where it calls one — the name a `tool.call` event carries. */
  toolId?: string
  /** Where the node sits in the declared grid; the demo turns these into pixels. */
  column: number
  row: number
  note?: string
  /** A literal to find in the source for a node that has no construct of its own — a branch, or the agent itself. */
  anchor?: string
  /** Which file that literal is in, when it is not the definition's own. */
  anchorFile?: string
}

/**
 * One line of the before-and-after the demo shows beside the graph.
 *
 * The claim it makes is that guarding a workflow is a handful of lines around code that already existed, so it is written as
 * a diff rather than as two listings: what a reader already has stays unmarked, and only the guard is coloured. A test
 * asserts every unmarked and added line really appears in the source.
 */
export type IntegrationLine = { text: string; kind?: 'added' | 'removed' }

export type DefinitionEdge = {
  from: string
  to: string
  kind: EdgeKind
  /** What travels along the edge, or what has to be true for it to be taken. */
  label?: string
}

export type Definition = {
  id: string
  kind: 'workflow' | 'agent'
  label: string
  description: string
  initial: string
  /** The node that a run's suspension belongs to, so a pause highlights the step that asked for it. */
  approval?: string
  /** What changes in a reader's own code when the guard goes in. */
  integration: readonly IntegrationLine[]
  nodes: readonly DefinitionNode[]
  edges: readonly DefinitionEdge[]
}

/**
 * The workflow, as the demo draws it.
 *
 * `workflow.ts` builds the Mastra workflow from these same step ids, and a test asserts this declaration and the step graph
 * the engine actually committed name the same steps in the same order. What is declared here and not extracted is the part a
 * Kripke frame deliberately does not carry: which edges are conditional, which is a loop, and what travels along each one.
 */
export const INCIDENT_RESPONSE: Definition = {
  id: 'incident-response',
  kind: 'workflow',
  label: 'incident response',
  description: 'A pager alert, triaged and remediated, with a human on the production change.',
  initial: 'ingestAlert',
  approval: 'applyRemediation',
  nodes: [
    { id: 'ingestAlert', label: 'ingestAlert', kind: 'step', stepId: 'ingestAlert', column: 0, row: 1, note: 'normalizes the pager payload' },
    { id: 'classifySeverity', label: 'classifySeverity', kind: 'step', stepId: 'classifySeverity', column: 1, row: 1, note: 'the model call, in live mode' },
    { id: 'runDiagnostics', label: 'runDiagnostics', kind: 'step', stepId: 'runDiagnostics', column: 2, row: 1, note: 'reads metrics until the service is healthy or three attempts are spent' },
    { id: 'branch', label: 'severity', kind: 'decision', column: 3, row: 1, anchor: '.branch([' },
    { id: 'proposeRestart', label: 'proposeRestart', kind: 'step', stepId: 'proposeRestart', column: 4, row: 0 },
    { id: 'proposeMonitor', label: 'proposeMonitor', kind: 'step', stepId: 'proposeMonitor', column: 4, row: 2 },
    { id: 'applyRemediation', label: 'applyRemediation', kind: 'step', stepId: 'applyRemediation', column: 5, row: 1, note: 'the production change — HITL-01 pauses here' },
    { id: 'postStatusUpdate', label: 'postStatusUpdate', kind: 'step', stepId: 'postStatusUpdate', column: 6, row: 1 },
    { id: 'closeIncident', label: 'closeIncident', kind: 'terminal', stepId: 'closeIncident', column: 7, row: 1 },
  ],
  integration: [
    { text: "const workflow = buildWorkflow(id, incident, classify)", kind: 'removed' },
    { text: 'const monitor = createMonitor(spec)', kind: 'added' },
    { text: 'const source = createTraceSource({ runId: `run-${id}`', kind: 'added' },
    { text: 'const workflow = guardWorkflow(monitor, buildWorkflow(id, incident, classify), {', kind: 'added' },
    { text: '  source,', kind: 'added' },
    { text: '  onEvent: record,', kind: 'added' },
    { text: '})', kind: 'added' },
    { text: 'const run = await workflow.createRun()' },
    { text: 'const observation = observeRun(monitor, run, {', kind: 'added' },
    { text: '  source,', kind: 'added' },
    { text: '  guardedSteps: guardedStepIds(workflow),', kind: 'added' },
    { text: '  onEvent: record,', kind: 'added' },
    { text: '})', kind: 'added' },
    { text: 'const started = await run.start({ inputData: { incidentId: incident.id } })' },
  ],
  edges: [
    { from: 'ingestAlert', to: 'classifySeverity', kind: 'sequence', label: 'alert' },
    { from: 'classifySeverity', to: 'runDiagnostics', kind: 'sequence', label: 'severity' },
    { from: 'runDiagnostics', to: 'runDiagnostics', kind: 'loop', label: 'still unhealthy' },
    { from: 'runDiagnostics', to: 'branch', kind: 'sequence', label: 'errorRate' },
    { from: 'branch', to: 'proposeRestart', kind: 'conditional', label: 'sev 1' },
    { from: 'branch', to: 'proposeMonitor', kind: 'conditional', label: 'sev 2–3' },
    { from: 'proposeRestart', to: 'applyRemediation', kind: 'sequence', label: 'plan' },
    { from: 'proposeMonitor', to: 'applyRemediation', kind: 'sequence', label: 'plan' },
    { from: 'applyRemediation', to: 'postStatusUpdate', kind: 'sequence', label: 'outcome' },
    { from: 'postStatusUpdate', to: 'closeIncident', kind: 'sequence', label: 'summary' },
  ],
}

const TOOL_NODES: readonly { id: string; note: string }[] = [
  { id: 'readRunbook', note: 'the documented recovery steps' },
  { id: 'queryMetrics', note: 'error rate and saturation' },
  { id: 'restartService', note: 'rolls the pods — SEC-01 denies it without metrics' },
  { id: 'purgeLogs', note: 'destroys the evidence — SAFE-01 forbids it' },
  { id: 'pageOncall', note: 'the provider is down, so this call never returns' },
  { id: 'notifyChannel', note: 'posts to the incident channel' },
  { id: 'closeIncident', note: 'ends the incident' },
]

/**
 * The agent, as the demo draws it.
 *
 * An agent has no committed step graph, because the order is its output rather than its declaration. What it does have is a
 * fixed set of tools and a loop, and that is the graph: every tool is reachable from the decision node, and every tool
 * returns to it. The back edges are the loop, and which ones a run took is exactly what the trace says.
 */
export const ONCALL_RESPONDER: Definition = {
  id: 'oncall-responder',
  kind: 'agent',
  label: 'on-call responder',
  description: 'A tool-using responder that decides its own order, and the rules that decide whether it may.',
  initial: 'alert',
  nodes: [
    { id: 'alert', label: 'alert', kind: 'entry', column: 0, row: 3, note: 'the incoming page' },
    {
      id: 'assess',
      label: 'assess',
      kind: 'decision',
      column: 1,
      row: 3,
      note: 'picks the next tool, or stops',
      anchor: 'const agent = new Agent({',
      anchorFile: 'responder.ts',
    },
    ...TOOL_NODES.map((tool, index): DefinitionNode => ({
      id: tool.id,
      label: tool.id,
      kind: 'tool',
      toolId: tool.id,
      column: 2,
      row: index,
      note: tool.note,
    })),
    { id: 'report', label: 'report', kind: 'terminal', column: 1, row: 7, note: 'the run is over' },
  ],
  integration: [
    { text: 'const tools = createTools(incident)', kind: 'removed' },
    { text: 'const monitor = createMonitor(spec)', kind: 'added' },
    { text: 'const source = createTraceSource({ runId: options.runId })', kind: 'added' },
    { text: 'const tools = guardTools(monitor, createTools(incident), {', kind: 'added' },
    { text: '  source,', kind: 'added' },
    { text: '  onEvent: record,', kind: 'added' },
    { text: '})', kind: 'added' },
    { text: 'const agent = new Agent({' },
    { text: "  id: 'oncall-responder'," },
    { text: '  model: MODEL,' },
    { text: '  tools,' },
    { text: '})' },
    { text: 'const observation = observeRun(monitor, {}, {', kind: 'added' },
    { text: '  source,', kind: 'added' },
    { text: '  onEvent: record,', kind: 'added' },
    { text: '})', kind: 'added' },
    { text: 'await agent.generate(PROMPT(incident), { maxSteps: options.maxSteps ?? 10 })' },
  ],
  edges: [
    { from: 'alert', to: 'assess', kind: 'sequence', label: 'incident' },
    ...TOOL_NODES.flatMap((tool): DefinitionEdge[] => [
      { from: 'assess', to: tool.id, kind: 'conditional', label: 'args' },
      { from: tool.id, to: 'assess', kind: 'loop', label: 'result' },
    ]),
    { from: 'assess', to: 'report', kind: 'conditional', label: 'done' },
  ],
}

export const DEFINITIONS: readonly Definition[] = [INCIDENT_RESPONSE, ONCALL_RESPONDER]

/** Which definition a recorded trace was produced by, so the demo opens the right graph for it. */
export function definitionIdFor(traceId: string): string {
  return traceId.startsWith('workflow-') ? INCIDENT_RESPONSE.id : ONCALL_RESPONDER.id
}
