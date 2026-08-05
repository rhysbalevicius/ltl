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

function jsonSchemaOf(schema: unknown, options: unknown): Record<string, unknown> | undefined {
  const converter = propsOf(schema)?.jsonSchema
  if (converter === undefined) return undefined
  try {
    return converter.input(options)
  } catch {
    return undefined
  }
}

function isFailure(result: unknown): boolean {
  return typeof result === 'object' && result !== null && Array.isArray((result as { issues?: unknown }).issues)
}

/**
 * Widens a step's suspend or resume schema to admit one extra variant.
 *
 * Written against the Standard Schema interface directly rather than through a validation library, so the adapter does not
 * force a schema dependency on anyone. The original validator still runs and still coerces on the normal path; a value it
 * rejects is passed through, which is how the guard's own variant gets in.
 */
export function widenSchema(original: unknown, variantJsonSchema: Record<string, unknown>): unknown {
  const originalValidate = propsOf(original)?.validate

  const validate: Validate = (value, options) => {
    if (originalValidate === undefined) return { value }
    let result: unknown
    try {
      result = originalValidate(value, options)
    } catch {
      return { value }
    }
    if (result instanceof Promise) {
      return result.then((settled) => (isFailure(settled) ? { value } : settled)).catch(() => ({ value }))
    }
    return isFailure(result) ? { value } : result
  }

  const jsonSchema = (options: unknown): Record<string, unknown> => {
    const base = jsonSchemaOf(original, options)
    return base === undefined ? variantJsonSchema : { anyOf: [base, variantJsonSchema] }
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
