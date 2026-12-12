import { z } from "zod";

/**
 * JSON Schema for a zod schema, shaped like the `zod-to-json-schema`
 * (target "openApi3", $refStrategy "none") output it replaced, so the
 * structured-output schemas sent to the model and openapi.internal.yaml keep
 * their shape:
 * - OpenAPI 3.0 dialect (`nullable: true`, no `$schema`), every schema inlined.
 * - The input side, and zod 3's rule for `required`: a key is optional when
 *   its schema accepts undefined (`.optional()`, `.default()`, `.catch()`,
 *   `z.unknown()`). A `.catch()` adds no `default`.
 * - A fixed `z.tuple()` keeps the positional `items: [...]` form.
 * - `z.guid()` gives `format: uuid` without zod 4's added `pattern`.
 * - Plain objects are closed (`additionalProperties: false`); `.loose()`
 *   objects stay open (`additionalProperties: true`).
 * - `.int()` without explicit bounds does not get zod 4's implicit
 *   +/- MAX_SAFE_INTEGER `minimum`/`maximum`.
 */
export function toOpenApiJsonSchema(schema: z.ZodType): Record<string, unknown> {
  return orderKeys(z.toJSONSchema(schema, {
    target: "openapi-3.0",
    io: "input",
    reused: "inline",
    cycles: "throw",
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      const def = zodSchema._zod.def;
      if (def.type === "object") {
        const open = def.catchall !== undefined && def.catchall._zod.def.type !== "never";
        jsonSchema.additionalProperties = open ? true : false;
        if (jsonSchema.required) {
          const required = jsonSchema.required.filter((k) => !(def.shape[k] && z.safeParse(def.shape[k], undefined).success));
          if (required.length > 0) jsonSchema.required = required;
          else delete jsonSchema.required;
        }
      }
      if (def.type === "catch") delete jsonSchema.default;
      const items = jsonSchema.items;
      if (def.type === "tuple" && !def.rest && typeof items === "object" && !Array.isArray(items) && items.anyOf) {
        jsonSchema.items = items.anyOf;
      }
      if (jsonSchema.type === "integer") {
        if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
        if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      }
      if (jsonSchema.format === "uuid" && typeof jsonSchema.pattern === "string") delete jsonSchema.pattern;
    },
  }) as Record<string, unknown>) as Record<string, unknown>;
}

const SCHEMA_MAPS = new Set(["properties"]);
const SCHEMA_LISTS = new Set(["anyOf", "oneOf", "allOf"]);
const SCHEMA_ONE = new Set(["items", "additionalProperties", "not"]);

/**
 * Puts keywords in the order zod-to-json-schema wrote them (`type` first,
 * an array's `items` before its bounds, `nullable` then `default` last), so
 * the generated openapi.internal.yaml stays byte-identical. Order carries no
 * meaning in JSON Schema.
 */
function orderKeys(s: unknown): unknown {
  if (!s || typeof s !== "object" || Array.isArray(s)) return s;
  const src = s as Record<string, unknown>;
  const tuple = Array.isArray(src["items"]);
  const middle = Object.keys(src).filter((k) => !["type", "nullable", "default", "items"].includes(k));
  if ("items" in src) {
    if (tuple) middle.push("items");
    else middle.unshift("items");
  }
  const out: Record<string, unknown> = {};
  for (const k of ["type", ...middle, "nullable", "default"]) {
    if (!(k in src)) continue;
    const v = src[k];
    if (SCHEMA_MAPS.has(k) && v && typeof v === "object") out[k] = Object.fromEntries(Object.entries(v).map(([p, ps]) => [p, orderKeys(ps)]));
    else if ((SCHEMA_LISTS.has(k) || (k === "items" && tuple)) && Array.isArray(v)) out[k] = v.map(orderKeys);
    else if (SCHEMA_ONE.has(k)) out[k] = orderKeys(v);
    else out[k] = v;
  }
  return out;
}
