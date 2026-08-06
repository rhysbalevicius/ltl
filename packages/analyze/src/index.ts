import { FORMAT_VERSION } from '@rhysbalevicius/ltl-core'
import type { MonitorSpec } from '@rhysbalevicius/ltl-core'
import { analyzeConsistency, analyzeVacuity, synthesizeWitness } from './analysis.js'
import type { ConsistencyReport, VacuityReport, WitnessReport } from './analysis.js'
import { verifyWorkflow } from './graph.js'
import type { GraphSource, VerifyReport } from './graph.js'
import { openSolver, SolverUnavailable } from './solve.js'

export type { Alphabet, FieldAlphabet } from './alphabet.js'
export { alphabetOf } from './alphabet.js'
export type { CtlReport, CtlResult, Witness as CtlWitness } from './ctl.js'
export {
  checkCtl,
  containsExistential,
  CUSTOM_PREDICATE_MESSAGE,
  labelGraph,
  linearOperatorMessage,
  PAYLOAD_MATCHER_MESSAGE,
} from './ctl.js'
export type { AnalyzeOptions, ConsistencyReport, Finding, VacuityReport, Witness, WitnessReport } from './analysis.js'
export { analyzeConsistency, analyzeVacuity, synthesizeWitness } from './analysis.js'
export type { Encoding } from './encode.js'
export { decode, encode, horizonFor } from './encode.js'
export type { GraphSource, Skeleton, VerifyFinding, VerifyReport } from './graph.js'
export { pathsOf, skeletonOf, traceOf, verifyWorkflow } from './graph.js'
export type { Assignment, Declarations, Problem, Term } from './ir.js'
export { evaluate } from './ir.js'
export type { Solver, Verdict } from './reference.js'
export { solveByEnumeration } from './reference.js'
export type { Z3Session } from './solve.js'
export { openSolver, SolverUnavailable } from './solve.js'

export type AnalyzeInfo = {
  readonly formatVersion: number
  readonly commands: readonly string[]
}

/** Capability probe read by the CLI after its dynamic import, so an older binary can say what a newer package offers. */
export const info: AnalyzeInfo = {
  formatVersion: FORMAT_VERSION,
  commands: ['vacuity', 'consistency', 'verify', 'witness'],
}

export type RunOptions = {
  horizon?: number
}

/**
 * Runs one analysis, opening and closing a solver session around it.
 *
 * The session owns worker threads, so a caller that forgets to close it hangs the process. Wrapping each command keeps that
 * detail here rather than in every caller, and the solver is never opened for the one analysis that does not need it.
 */
export async function withSolver<T>(work: (solver: Awaited<ReturnType<typeof openSolver>>['solve']) => Promise<T>): Promise<T> {
  const session = await openSolver()
  try {
    return await work(session.solve)
  } finally {
    session.close()
  }
}

export async function vacuity(spec: MonitorSpec, options: RunOptions = {}): Promise<VacuityReport> {
  return withSolver((solver) => analyzeVacuity(spec, { solver, ...options }))
}

export async function consistency(spec: MonitorSpec, options: RunOptions = {}): Promise<ConsistencyReport> {
  return withSolver((solver) => analyzeConsistency(spec, { solver, ...options }))
}

export async function witness(spec: MonitorSpec, ruleId: string, options: RunOptions = {}): Promise<WitnessReport> {
  return withSolver((solver) => synthesizeWitness(spec, ruleId, { solver, ...options }))
}

/** Verification against a declared graph needs no solver: the graph is finite, so its paths are walked through the engine. */
export function verify(spec: MonitorSpec, workflow: GraphSource): VerifyReport {
  return verifyWorkflow(spec, workflow)
}

export { SolverUnavailable as SolverError }
