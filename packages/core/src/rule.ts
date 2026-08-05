import type { Formula } from './formula.js'
import type { Action } from './verdict.js'

/**
 * The single rule shape every authoring layer produces, so reports and the viewer stay uniform.
 *
 * `mode` overrides the monitor's global `onViolation`; omitting it inherits that default.
 */
export type Rule = {
  id: string
  description: string
  formula: Formula
  mode?: Action
}
