/**
 * Anything that carries the id an adapter will stamp on the events it produces — a tool, a workflow step.
 *
 * Naming a tool in a rule by repeating its id as a string makes the rule a copy of a fact rather than a reference to it, and
 * the two drift: the tool is renamed, the rule keeps matching a name nothing emits any more, and the rule does not fail —
 * it silently stops firing, which is the worst way for a guardrail to break. Passing the tool itself makes the compiler
 * responsible for the correspondence, and makes a rename propagate rather than rot.
 *
 * The shape is structural on purpose. The engine has no dependency on any agent framework and is not about to acquire one
 * for a single field; anything with a string `id` satisfies this, which is what a Mastra tool and a Mastra step both are.
 */
export type Identified = { readonly id: string }

/** A tool or step, named by its id or passed as itself. */
export type Ref = string | Identified

/**
 * Whether a value is carrying an id rather than being a proposition.
 *
 * Nothing in the formula language has an `id` — every node is discriminated by `kind`, and a matcher carries `kind`, `name`
 * and `payload` — so the test is total rather than a heuristic that could one day collide.
 */
export function isIdentified(value: unknown): value is Identified {
  return typeof value === 'object' && value !== null && typeof (value as Identified).id === 'string'
}

/** The name an event will carry for this tool or step. */
export function idOf(ref: Ref): string {
  return typeof ref === 'string' ? ref : ref.id
}
