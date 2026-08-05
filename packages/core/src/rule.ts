import type { Formula } from './formula'
import type { Action } from './verdict'

/**
 * The single rule shape every authoring layer produces, so reports and the viewer stay uniform (DESIGN §7).
 *
 * `mode` overrides the monitor's global `onViolation`; omitting it inherits that default.
 */
export type Rule = {
  id: string
  description: string
  formula: Formula
  mode?: Action
}
