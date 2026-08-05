import { FORMAT_VERSION } from '@rhysbalevicius/ltl-core'

export type AnalyzeInfo = {
  readonly formatVersion: number
  readonly commands: readonly string[]
}

/** Capability probe read by the CLI after its dynamic import (DESIGN §12); the analysis commands themselves land at M8. */
export const info: AnalyzeInfo = { formatVersion: FORMAT_VERSION, commands: [] }
