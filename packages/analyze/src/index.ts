import { FORMAT_VERSION } from '@rhysbalevicius/ltl-core'

export type AnalyzeInfo = {
  readonly formatVersion: number
  readonly commands: readonly string[]
}

/** Capability probe read by the CLI after its dynamic import; the analysis commands themselves are not implemented yet. */
export const info: AnalyzeInfo = { formatVersion: FORMAT_VERSION, commands: [] }
