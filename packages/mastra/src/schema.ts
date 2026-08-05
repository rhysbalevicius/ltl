type Validate = (value: unknown, options?: unknown) => unknown

type StandardProps = {
  version: 1
  vendor: string
  validate: Validate
  jsonSchema: {
    input: (options: unknown) => Record<string, unknown>
    output: (options: unknown) => Record<string, unknown>
  }
}

type StandardSchema = { readonly '~standard': StandardProps }

function propsOf(schema: unknown): Partial<StandardProps> | undefined {
  if (typeof schema !== 'object' || schema === null) return undefined
  const props = (schema as { '~standard'?: unknown })['~standard']
  return typeof props === 'object' && props !== null ? (props as Partial<StandardProps>) : undefined
}

function isFailure(result: unknown): boolean {
  return typeof result === 'object' && result !== null && Array.isArray((result as { issues?: unknown }).issues)
}

/** Falls back to the variant's own `required` list: a value carrying every required key is one of ours. */
function requiredKeysMatcher(variantJsonSchema: Record<string, unknown>): (value: unknown) => boolean {
  const required = variantJsonSchema['required']
  const keys = Array.isArray(required) ? required.filter((key): key is string => typeof key === 'string') : []
  return (value) => typeof value === 'object' && value !== null && keys.every((key) => key in value)
}

/**
 * Widens a step's suspend or resume schema to admit one extra variant.
 *
 * Written against the Standard Schema interface directly rather than through a validation library, so the adapter does not
 * force a schema dependency on anyone. The original validator still runs and still coerces on the normal path. Only a value
 * the caller recognises as its own variant bypasses it — anything else keeps the original's rejection, so widening a schema
 * does not quietly turn validation off for every other payload the step might be resumed with.
 *
 * `matchesVariant` defaults to "carries every key the variant JSON schema requires", which is enough for a variant keyed by a
 * marker property. Pass an explicit predicate when the variant is recognised by something narrower.
 */
export function widenSchema(
  original: unknown,
  variantJsonSchema: Record<string, unknown>,
  matchesVariant: (value: unknown) => boolean = requiredKeysMatcher(variantJsonSchema),
): unknown {
  const originalValidate = propsOf(original)?.validate

  const validate: Validate = (value, options) => {
    if (originalValidate === undefined) return { value }
    let result: unknown
    try {
      result = originalValidate(value, options)
    } catch (error) {
      // A validator that throws is broken rather than dissenting; the variant still has to get through, but nothing else does.
      if (matchesVariant(value)) return { value }
      throw error
    }
    if (result instanceof Promise) {
      return result.then((settled) => (isFailure(settled) && matchesVariant(value) ? { value } : settled))
    }
    return isFailure(result) && matchesVariant(value) ? { value } : result
  }

  const jsonSchema = (options: unknown): Record<string, unknown> => {
    const converter = propsOf(original)?.jsonSchema
    if (converter === undefined) return variantJsonSchema
    try {
      return { anyOf: [converter.input(options), variantJsonSchema] }
    } catch {
      // The original schema exists but will not convert. Describing only the variant would claim the step accepts nothing
      // else, which is the opposite of what widening did, so the union goes unconstrained instead.
      return {}
    }
  }

  const widened: StandardSchema = {
    '~standard': {
      version: 1,
      vendor: 'ltl',
      validate,
      jsonSchema: { input: jsonSchema, output: jsonSchema },
    },
  }

  return widened
}
