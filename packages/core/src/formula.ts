import type { Matcher } from './matcher.js'
import type { Prop } from './proposition.js'

/** `matcher` is present whenever the atom came from the serializable front door; `P.custom` atoms carry only the compiled prop. */
export type Atom = { kind: 'atom'; prop: Prop; matcher?: Matcher }
export type Not = { kind: 'not'; operand: Formula }
export type And = { kind: 'and'; operands: readonly Formula[] }
export type Or = { kind: 'or'; operands: readonly Formula[] }
export type Implies = { kind: 'implies'; antecedent: Formula; consequent: Formula }

/** Safety-flavoured `G`: monitorable with finite state because a violation is witnessed at the first failing event. */
export type Always = { kind: 'always'; operand: Formula }

export type Prev = { kind: 'prev'; operand: Formula }
export type Once = { kind: 'once'; operand: Formula }
export type Historically = { kind: 'historically'; operand: Formula }

/** `left S right`: `right` held at some past event and `left` has held at every event since. */
export type Since = { kind: 'since'; left: Formula; right: Formula }

export type Next = { kind: 'next'; operand: Formula }

/** Bounded liveness. `within` is required at Layer 1: an implicit bound would silently change what violates. */
export type Eventually = { kind: 'eventually'; operand: Formula; within: number }

export type Formula =
  | Atom
  | Not
  | And
  | Or
  | Implies
  | Always
  | Prev
  | Once
  | Historically
  | Since
  | Next
  | Eventually

export type FormulaKind = Formula['kind']
