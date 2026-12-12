// The four FounderOS keywords that extend JSON Schema 2020-12 where it can't
// express a rule (contracts/common.json, $comment). Any server that validates
// against contracts/ implements the same four.
import type { ErrorObject, KeywordDefinition } from 'ajv';

// A keyword's validate function: Ajv reads errors off the function itself.
type DataValidateFunction = ((schema: unknown, data: unknown) => boolean) & { errors?: Partial<ErrorObject>[] | null };

type Pair = [string, string];
type Total = { array: string; field: string; max: number };

function fail(fn: DataValidateFunction, keyword: string, message: string, params: Record<string, unknown>): false {
  // Ajv fills instancePath and schemaPath when they're left unset.
  fn.errors = [{ keyword, message, params }];
  return false;
}

/** The byte length of a value as compact JSON in UTF-8. */
export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
}

function maxBytes(): KeywordDefinition {
  const validate = function check(schema: unknown, data: unknown): boolean {
    const limit = schema as number;
    const bytes = jsonBytes(data);
    return bytes <= limit || fail(check as DataValidateFunction, 'x-fos-maxBytes', `must be at most ${limit} bytes as compact JSON, is ${bytes}`, { limit, bytes });
  };
  return { keyword: 'x-fos-maxBytes', schemaType: 'number', errors: true, validate: validate as never };
}

function ordered(keyword: 'x-fos-lte' | 'x-fos-lt'): KeywordDefinition {
  const strict = keyword === 'x-fos-lt';
  const validate = function check(schema: unknown, data: unknown) {
    if (data === null || typeof data !== 'object' || Array.isArray(data)) return true;
    const obj = data as Record<string, unknown>;
    for (const [a, b] of schema as Pair[]) {
      const x = obj[a];
      const y = obj[b];
      if (typeof x !== 'number' || typeof y !== 'number') continue;
      if (strict ? !(x < y) : !(x <= y)) {
        return fail(check as DataValidateFunction, keyword, `${a} must be ${strict ? 'less than' : 'at most'} ${b} (${x} against ${y})`, { a, b });
      }
    }
    return true;
  };
  return {
    keyword,
    schemaType: 'array',
    errors: true,
    metaSchema: { type: 'array', items: { type: 'array', minItems: 2, maxItems: 2, items: { type: 'string' } } },
    validate: validate as never,
  };
}

function maxTotal(): KeywordDefinition {
  const validate = function check(schema: unknown, data: unknown) {
    const { array, field, max } = schema as Total;
    if (data === null || typeof data !== 'object') return true;
    const list = (data as Record<string, unknown>)[array];
    if (!Array.isArray(list)) return true;
    let total = 0;
    for (const entry of list) {
      const inner = entry && typeof entry === 'object' ? (entry as Record<string, unknown>)[field] : undefined;
      if (Array.isArray(inner)) total += inner.length;
    }
    return total <= max || fail(check as DataValidateFunction, 'x-fos-maxTotal', `${array}[*].${field} must hold at most ${max} entries in all, holds ${total}`, { max, total });
  };
  return {
    keyword: 'x-fos-maxTotal',
    schemaType: 'object',
    errors: true,
    metaSchema: {
      type: 'object',
      required: ['array', 'field', 'max'],
      properties: { array: { type: 'string' }, field: { type: 'string' }, max: { type: 'integer', minimum: 0 } },
      additionalProperties: false,
    },
    validate: validate as never,
  };
}

export const fosKeywords: KeywordDefinition[] = [maxBytes(), ordered('x-fos-lte'), ordered('x-fos-lt'), maxTotal()];
