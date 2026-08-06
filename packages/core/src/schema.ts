import { CTL } from './ctl.js'
import { ValidationError } from './errors.js'
import type { ValidationIssue } from './errors.js'
import type { CtlBinaryOp, CtlUnaryOp, Formula } from './formula.js'
import { LTL } from './ltl.js'
import type { Matcher } from './matcher.js'
import { parseMatcher, TRACE_EVENT_KINDS, validateMatcher } from './matcher.js'
import { CTL_BINARY_OPS, CTL_UNARY_OPS, FORMULA_KINDS, UNBOUNDED_LIVENESS_MESSAGE } from './wellformed.js'

export type AtomJson = { kind: 'atom'; matcher: Matcher }
export type FormulaJson =
  | AtomJson
  | { kind: 'not' | 'always' | 'prev' | 'once' | 'historically' | 'next'; operand: FormulaJson }
  | { kind: 'and' | 'or'; operands: readonly FormulaJson[] }
  | { kind: 'implies'; antecedent: FormulaJson; consequent: FormulaJson }
  | { kind: 'since'; left: FormulaJson; right: FormulaJson }
  | { kind: 'eventually'; operand: FormulaJson; within: number }
  | { kind: 'quantified'; op: CtlUnaryOp; sub: FormulaJson }
  | { kind: 'quantified'; op: CtlBinaryOp; left: FormulaJson; right: FormulaJson }

const UNARY_KINDS = ['not', 'always', 'prev', 'once', 'historically', 'next'] as const

function unaryVariant(kind: string): Record<string, unknown> {
  return {
    type: 'object',
    properties: { kind: { const: kind }, operand: { $ref: '#/$defs/formula' } },
    required: ['kind', 'operand'],
    additionalProperties: false,
  }
}

function nAryVariant(kind: string): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      kind: { const: kind },
      operands: { type: 'array', minItems: 1, items: { $ref: '#/$defs/formula' } },
    },
    required: ['kind', 'operands'],
    additionalProperties: false,
  }
}

function comparisonVariant(op: string): Record<string, unknown> {
  return {
    type: 'object',
    properties: { op: { const: op }, value: { type: 'number' } },
    required: ['op', 'value'],
    additionalProperties: false,
  }
}

/**
 * JSON Schema for the serializable formula AST and its matcher vocabulary.
 *
 * Two deliberate gaps. Atoms serialize as matchers only: a rule written with the custom-predicate escape hatch is TypeScript,
 * not data. And `kind` on a matcher is enumerated here even though the runtime parser accepts unrecognised kinds with a
 * warning — the schema is the authoring contract, so a typo should fail it, while a rule set from a newer adapter should still
 * load. Structural rules the library adds on top, such as `always` being root-only, are not expressible here and are checked at
 * construction.
 */
export const formulaSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/rhysbalevicius/ltl/schema/formula.json',
  title: 'ltl formula',
  description: 'A temporal property over agent and workflow trace events.',
  $ref: '#/$defs/formula',
  $defs: {
    jsonValue: {
      description: 'Any JSON value.',
    },
    fieldMatcher: {
      description: 'A test applied to one payload field, addressed by a dot-separated path.',
      oneOf: [
        {
          type: 'object',
          properties: { op: { const: 'eq' }, value: { $ref: '#/$defs/jsonValue' } },
          required: ['op', 'value'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: { op: { const: 'ne' }, value: { $ref: '#/$defs/jsonValue' } },
          required: ['op', 'value'],
          additionalProperties: false,
        },
        comparisonVariant('gt'),
        comparisonVariant('gte'),
        comparisonVariant('lt'),
        comparisonVariant('lte'),
        {
          type: 'object',
          properties: {
            op: { const: 'oneOf' },
            values: { type: 'array', minItems: 1, items: { $ref: '#/$defs/jsonValue' } },
          },
          required: ['op', 'values'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            op: { const: 'matches' },
            pattern: {
              type: 'string',
              description: 'Regular-expression source. That it compiles is checked when the rule is parsed.',
            },
            flags: {
              type: 'string',
              pattern: '^[dimsuv]*$',
              description: "Regular-expression flags. `g` and `y` are excluded: they make a pattern stateful between tests.",
            },
          },
          required: ['op', 'pattern'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: { op: { const: 'exists' } },
          required: ['op'],
          additionalProperties: false,
        },
      ],
    },
    matcher: {
      description: 'A proposition over a single trace event.',
      type: 'object',
      properties: {
        kind: { enum: [...TRACE_EVENT_KINDS] },
        name: { type: 'string', minLength: 1, description: 'Tool or step identifier.' },
        payload: {
          type: 'object',
          additionalProperties: { $ref: '#/$defs/fieldMatcher' },
          description: 'Field path to test, where a dotted path reaches into nested payloads.',
        },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    formula: {
      oneOf: [
        {
          type: 'object',
          properties: { kind: { const: 'atom' }, matcher: { $ref: '#/$defs/matcher' } },
          required: ['kind', 'matcher'],
          additionalProperties: false,
        },
        ...UNARY_KINDS.map(unaryVariant),
        nAryVariant('and'),
        nAryVariant('or'),
        {
          type: 'object',
          properties: {
            kind: { const: 'implies' },
            antecedent: { $ref: '#/$defs/formula' },
            consequent: { $ref: '#/$defs/formula' },
          },
          required: ['kind', 'antecedent', 'consequent'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            kind: { const: 'since' },
            left: { $ref: '#/$defs/formula' },
            right: { $ref: '#/$defs/formula' },
          },
          required: ['kind', 'left', 'right'],
          additionalProperties: false,
        },
        {
          type: 'object',
          properties: {
            kind: { const: 'eventually' },
            operand: { $ref: '#/$defs/formula' },
            within: {
              type: 'integer',
              minimum: 1,
              description: 'Bound in events. Required: unbounded liveness has no finite-prefix verdict.',
            },
          },
          required: ['kind', 'operand', 'within'],
          additionalProperties: false,
        },
      ],
    },
  },
} as const

/**
 * The full authoring schema: everything `formulaSchema` accepts plus the CTL path quantifiers.
 *
 * `formulaSchema` keeps its name and meaning — the monitorable fragment, what `createMonitor` and LLM rule drafting accept.
 * This schema is the superset for the analyze surface, where quantified rules are evaluated against a workflow graph. The
 * subset relation (every `formulaSchema`-valid document validates here) is asserted by a property test.
 */
export const fullFormulaSchema = (() => {
  const schema = JSON.parse(JSON.stringify(formulaSchema)) as {
    $id: string
    title: string
    description: string
    $defs: { formula: { oneOf: Record<string, unknown>[] } }
  }
  schema.$id = 'https://github.com/rhysbalevicius/ltl/schema/formula-full.json'
  schema.title = 'ltl formula, full fragment'
  schema.description = 'A temporal property over trace events, including the CTL path quantifiers evaluated against a workflow graph.'
  schema.$defs.formula.oneOf.push(
    {
      type: 'object',
      properties: {
        kind: { const: 'quantified' },
        op: { enum: [...CTL_UNARY_OPS] },
        sub: { $ref: '#/$defs/formula' },
      },
      required: ['kind', 'op', 'sub'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        kind: { const: 'quantified' },
        op: { enum: [...CTL_BINARY_OPS] },
        left: { $ref: '#/$defs/formula' },
        right: { $ref: '#/$defs/formula' },
      },
      required: ['kind', 'op', 'left', 'right'],
      additionalProperties: false,
    },
  )
  return schema as Record<string, unknown>
})()

/** Strips the compiled predicates, leaving the wire form. Throws when a rule was written with the custom-predicate escape hatch. */
export function formulaToJSON(formula: Formula, path = 'formula'): FormulaJson {
  switch (formula.kind) {
    case 'atom':
      if (formula.matcher === undefined) {
        throw new ValidationError('formula', [
          {
            path,
            message: `the proposition '${formula.prop.name}' is a custom predicate, which is TypeScript rather than data and cannot be serialized`,
          },
        ])
      }
      return { kind: 'atom', matcher: formula.matcher }
    case 'not':
    case 'always':
    case 'prev':
    case 'once':
    case 'historically':
    case 'next':
      return { kind: formula.kind, operand: formulaToJSON(formula.operand, `${path}.operand`) }
    case 'and':
    case 'or':
      return {
        kind: formula.kind,
        operands: formula.operands.map((operand, index) =>
          formulaToJSON(operand, `${path}.operands[${index}]`),
        ),
      }
    case 'implies':
      return {
        kind: 'implies',
        antecedent: formulaToJSON(formula.antecedent, `${path}.antecedent`),
        consequent: formulaToJSON(formula.consequent, `${path}.consequent`),
      }
    case 'since':
      return {
        kind: 'since',
        left: formulaToJSON(formula.left, `${path}.left`),
        right: formulaToJSON(formula.right, `${path}.right`),
      }
    case 'eventually':
      return {
        kind: 'eventually',
        operand: formulaToJSON(formula.operand, `${path}.operand`),
        within: formula.within,
      }
    case 'quantified':
      return 'sub' in formula
        ? { kind: 'quantified', op: formula.op, sub: formulaToJSON(formula.sub, `${path}.sub`) }
        : {
            kind: 'quantified',
            op: formula.op,
            left: formulaToJSON(formula.left, `${path}.left`),
            right: formulaToJSON(formula.right, `${path}.right`),
          }
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reject(path: string, message: string): never {
  throw new ValidationError('formula', [{ path, message }])
}

/** Re-roots the paths of a construction-time rejection so an error names its position in the document that was parsed. */
function at<T>(path: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error
    const issues: ValidationIssue[] = error.issues.map((issue) => ({
      path: issue.path === path ? path : `${path}.${issue.path}`,
      message: issue.message,
    }))
    throw new ValidationError('formula', issues)
  }
}

function child(value: Record<string, unknown>, key: string, path: string): Formula {
  if (!Object.hasOwn(value, key)) reject(`${path}.${key}`, `\`${value['kind']}\` is missing its \`${key}\``)
  return parseFormula(value[key], `${path}.${key}`)
}

/**
 * Validates a formula that arrived as data and compiles its matchers back into predicates.
 *
 * Construction runs through the same combinators a TypeScript author uses, so a drafted rule meets the identical structural
 * rules and reports the same errors, with paths rooted at the document it came from.
 */
export function parseFormula(value: unknown, path = 'formula'): Formula {
  if (!isPlainObject(value)) reject(path, 'expected a formula node')

  const kind = value['kind']
  if (typeof kind !== 'string' || !(FORMULA_KINDS as readonly string[]).includes(kind)) {
    reject(
      `${path}.kind`,
      `unknown operator ${JSON.stringify(kind)}; expected one of ${FORMULA_KINDS.join(', ')}`,
    )
  }

  switch (kind) {
    case 'atom': {
      if (!Object.hasOwn(value, 'matcher')) {
        reject(`${path}.matcher`, 'an atom serializes as a matcher; add one or author this rule in TypeScript')
      }
      const report = validateMatcher(value['matcher'], `${path}.matcher`)
      if (report.issues.length > 0) throw new ValidationError('formula', report.issues)
      return LTL.atom(parseMatcher(value['matcher']))
    }
    case 'not':
    case 'always':
    case 'prev':
    case 'once':
    case 'historically':
    case 'next': {
      const operand = child(value, 'operand', path)
      return at(path, () => LTL[kind](operand))
    }
    case 'and':
    case 'or': {
      const operands = value['operands']
      if (!Array.isArray(operands)) reject(`${path}.operands`, 'expected an array of formulas')
      const parsed = operands.map((operand, index) => parseFormula(operand, `${path}.operands[${index}]`))
      return at(path, () => LTL[kind](...parsed))
    }
    case 'implies': {
      const antecedent = child(value, 'antecedent', path)
      const consequent = child(value, 'consequent', path)
      return at(path, () => LTL.implies(antecedent, consequent))
    }
    case 'since': {
      const left = child(value, 'left', path)
      const right = child(value, 'right', path)
      return at(path, () => LTL.since(left, right))
    }
    case 'quantified': {
      const op = value['op']
      if ((CTL_UNARY_OPS as readonly string[]).includes(op as string)) {
        const sub = child(value, 'sub', path)
        return at(path, () => CTL[op as CtlUnaryOp](sub))
      }
      if ((CTL_BINARY_OPS as readonly string[]).includes(op as string)) {
        const left = child(value, 'left', path)
        const right = child(value, 'right', path)
        return at(path, () => CTL[op as CtlBinaryOp](left, right))
      }
      reject(
        `${path}.op`,
        `unknown path quantifier ${JSON.stringify(op)}; expected one of ${[...CTL_UNARY_OPS, ...CTL_BINARY_OPS].join(', ')}`,
      )
    }
    default: {
      const operand = child(value, 'operand', path)
      if (!Object.hasOwn(value, 'within')) reject(`${path}.within`, UNBOUNDED_LIVENESS_MESSAGE)
      return at(path, () => LTL.eventually(operand, { within: value['within'] as number }))
    }
  }
}
