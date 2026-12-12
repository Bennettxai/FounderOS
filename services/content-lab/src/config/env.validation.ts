import { z } from "zod";

/**
 * The fork's one env schema (M03 §6.9, W6, W15). CINTEL's `.env.example`
 * omitted INTERNAL_API_KEY, SUPABASE_ANON_KEY, CORS_ORIGIN, DATABASE_URL and
 * APIFY_TOKEN, so a backend started from it failed validation; this schema
 * and `.env.example` now list the same names, and `env.test.ts` boots the
 * example with fake values. Optional provider keys stay optional: a missing
 * key makes that capability `not_configured`, it never throws at boot.
 */
const emptyToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optionalString = (min = 1) => z.preprocess(emptyToUndefined, z.string().min(min).optional());
const optionalUrl = () => z.preprocess(emptyToUndefined, z.url().optional());
const flag = () =>
  z.preprocess(emptyToUndefined, z.enum(["0", "1", "true", "false"]).optional()).transform((v) => v === "1" || v === "true");

export const envValidationSchema = z.object({
  // Runtime
  NODE_ENV: z.preprocess(emptyToUndefined, z.enum(["development", "production", "test"]).default("development")),
  PORT: z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(65535).default(3001)),
  // W7: loopback by default; CINTEL listened on 0.0.0.0.
  CONTENT_LAB_HOST: z.preprocess(emptyToUndefined, z.string().min(1).default("127.0.0.1")),
  // W4: FOS_MODE=1 drops CINTEL's own money schedules; Go starts those runs.
  FOS_MODE: z.preprocess(emptyToUndefined, z.enum(["0", "1"]).default("1")),
  LAB_TZ: z.preprocess(emptyToUndefined, z.string().min(1).default("UTC")),
  LAB_DRY: flag(),
  CORS_ORIGIN: optionalUrl(),

  // Supabase (written by scripts/fos-bootstrap.ts from `supabase status -o env`)
  SUPABASE_URL: z.url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  SUPABASE_ANON_KEY: z.string().min(1),
  DATABASE_URL: z.string().min(1),
  // The fos_internal login: internal/v1 handlers run as this role under RLS.
  FOS_INTERNAL_DB_URL: z.string().min(1),

  // Service auth: Go sends it as X-Internal-Key (CINTEL_INTERNAL_KEY there).
  INTERNAL_API_KEY: z.string().min(32),

  // W15: one Apify name. The workspace key Go passes per run wins.
  APIFY_TOKEN: optionalString(),

  // Analysis (install level only, §11 Q1)
  GEMINI_API_KEY: optionalString(20),
  GEMINI_MODEL: z.preprocess(emptyToUndefined, z.string().min(1).default("gemini-2.0-flash")),

  // Speech to text (install level only, §11 Q3)
  OPENAI_API_KEY: optionalString(),
  LAB_STT_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["openai", "gemini"]).optional()),
  LAB_STT_PRICE_PER_MIN_USD: z.preprocess(emptyToUndefined, z.coerce.number().min(0).default(0.006)),

  // Optional sources. No public RSSHub fallback: unset means Not set up.
  RSSHUB_URL: optionalUrl(),
  RAPIDAPI_KEY: optionalString(),
  GITHUB_TOKEN: optionalString(),
  PRODUCTHUNT_TOKEN: optionalString(),
  LAB_CONTACT_URL: optionalUrl(),
});

export type AppEnv = z.infer<typeof envValidationSchema>;

/** The env names the schema reads, in order (`.env.example` lists exactly these). */
export const ENV_NAMES = Object.keys(envValidationSchema.shape);
