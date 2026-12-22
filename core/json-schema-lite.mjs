// The small JSON Schema subset VIS records need. A keyword it does not implement throws at compile time, so a
// schema cannot claim a rule that nothing enforces.

const SUPPORTED = new Set(['$schema', '$id', 'title', 'description', 'type', 'additionalProperties', 'required', 'properties', 'const', 'enum', 'pattern', 'minLength', 'maxLength', 'minimum', 'minItems', 'maxItems', 'items', 'format'])
const ISO_WITH_ZONE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(\.\d{1,9})?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/

export const isStrictDateTime = (v) => {
  if (typeof v !== 'string' || !ISO_WITH_ZONE.test(v)) return false
  // Date.parse rolls 2026-02-31 into March; reject days that do not exist.
  const [y, m, d] = v.slice(0, 10).split('-').map(Number)
  const day = new Date(Date.UTC(y, m - 1, d))
  return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d && !Number.isNaN(Date.parse(v))
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v))
const TYPE_TESTS = {
  string: (v) => typeof v === 'string',
  integer: (v) => Number.isSafeInteger(v),
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
  object: isPlainObject,
  array: (v) => Array.isArray(v),
}

function assertSupported(node, path) {
  if (!node || typeof node !== 'object') return
  for (const k of Object.keys(node)) {
    if (!SUPPORTED.has(k)) throw new Error(`schema uses unsupported keyword ${k} at ${path}`)
  }
  for (const t of [node.type].flat().filter(Boolean)) {
    if (!Object.hasOwn(TYPE_TESTS, t)) throw new Error(`schema uses unsupported type ${t} at ${path}`)
  }
  if (node.additionalProperties !== undefined && typeof node.additionalProperties !== 'boolean') throw new Error(`schema uses unsupported additionalProperties at ${path}`)
  if (node.format !== undefined && node.format !== 'date-time') throw new Error(`schema uses unsupported format at ${path}`)
  for (const [k, v] of Object.entries(node.properties ?? {})) assertSupported(v, `${path}/properties/${k}`)
  if (node.items) assertSupported(node.items, `${path}/items`)
}

function validateNode(value, schema, path, errors) {
  if (Object.hasOwn(schema, 'const') && value !== schema.const) { errors.push(`${path}:const`); return }
  if (schema.enum && !schema.enum.includes(value)) { errors.push(`${path}:enum`); return }
  if (schema.type) {
    if (![schema.type].flat().some((t) => TYPE_TESTS[t](value))) { errors.push(`${path}:type`); return }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}:minLength`)
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}:maxLength`)
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}:pattern`)
    if (schema.format === 'date-time' && !isStrictDateTime(value)) errors.push(`${path}:format`)
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}:minimum`)
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}:minItems`)
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}:maxItems`)
    if (schema.items) for (let i = 0; i < value.length; i++) validateNode(value[i], schema.items, `${path}[${i}]`, errors)
  }
  if (isPlainObject(value)) {
    for (const k of schema.required ?? []) if (!Object.hasOwn(value, k)) errors.push(`${path}.${k}:required`)
    const known = schema.properties ?? {}
    for (const k of Object.getOwnPropertyNames(value)) {
      if (Object.hasOwn(known, k)) validateNode(value[k], known[k], `${path}.${k}`, errors)
      else if (schema.additionalProperties === false) errors.push(`${path}.${k}:additional`)
    }
  }
}

/** Returns a validator: value -> list of `path:rule` errors, empty when valid. */
export function compileSchema(schema) {
  assertSupported(schema, '#')
  return (value) => {
    const errors = []
    validateNode(value, schema, '$', errors)
    return errors
  }
}
