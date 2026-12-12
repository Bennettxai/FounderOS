# Upstream

The Content Lab service is a fork of CINTEL (SPEC D6, spec/modules/M03-content-lab.md §6.1).

| Field | Value |
|---|---|
| Source repo | `brodyautomates/contentintel` (Brody's own repo) |
| Commit | `1b6e146a352bb017cd46a869e5f3fee657303d0d` ("chore: unschedule all pg_cron edge function jobs", 2026-02-22) |
| Forked | 2026-11-23 |
| Taken | `backend/` (NestJS 10 on Fastify, pg-boss, vitest) at the service root; `supabase/config.toml`; `supabase/migrations/` (112 files, unchanged) |
| Supabase CLI | not installed on the build machine on 2026-11-23 (Docker is not installed either); recorded here once `supabase start` runs |

## Dropped from the fork

- `frontend/` (React app; FounderOS draws Content Lab in `web/` from the glass library)
- `api/` (Vercel serverless handlers), `vercel.json`, `railway.toml`
- every edge function under `supabase/functions/` (the edge runtime is off): Stripe (`create-checkout`, `stripe-webhook`), `chat-agent`, and the rest. `fetch-transcript`'s YouTube transcript logic moves into the Nest `TranscriptWorker` (W16)
- the root `docker-compose.yml`, `scripts/`, `docs/` (CINTEL's own; the brain audit stays the reference)

Kept and unused: the `export` and `suggestions` modules' public routes, `/chat/stream` (FounderOS chat is M05).

## Rules

- CINTEL's 112 migrations are never edited. FounderOS changes are new files named `20261122<seq>_fos_<what>.sql`.
- New code lives in `src/modules/internal/` (the `internal/v1` API Go calls) and `src/modules/lab/` (measures, generation, radar, ledger, playbook, views, spend).
- CINTEL code may move inside the fork when a wiring fix needs it (§6.3); each change names its W id in a comment.

## What the fork found and fixed (2026-11-23)

CINTEL at `1b6e146` did not boot and its history does not replay:

| Finding | Fix |
|---|---|
| The 112 migrations do not apply from scratch: `20260211000012_signals_and_feeds.sql` drops `creators`, which 55 later files need; two migration lines (generated and hand-written) define the same tables. `supabase db reset` stops there even with Docker | Not edited (out of scope, §10). A real install needs a schema baseline dumped from the CINTEL project (`supabase db dump --schema-only`), added as the first migration. The fos_ migrations are written to apply on top of that schema; their DB tests run on local Postgres over `test/db/supabase-shim.sql` plus `test/db/cintel-core.sql` |
| Every `BaseWorker` subclass inherited `@Inject(PG_BOSS)` at constructor index 0, so Nest could not build `ScrapeWorker`, `EnrichmentWorker`, `TranscriptWorker` or `ScoringWorker` | `@Inject(PG_BOSS_TOKEN)` on each subclass's own `boss` parameter |
| `import PgBoss from "pg-boss"` compiled to `pg_boss_1.default` (no `esModuleInterop`) | `esModuleInterop: true` |
| `@fastify/helmet` 13 and `@fastify/rate-limit` 10 need Fastify 5; `@nestjs/platform-fastify` 10 ships Fastify 4 | pinned to 11.1.1 and 9.1.0 |
| A global `ValidationPipe` without the `class-validator` package (no DTO uses it) | removed; bodies are validated with zod |
| W1 to W18 of M03 §6.3 | see the commits; each change names its W id |

How the fork runs without Docker: `make fos-lab-dev` builds `fos_cintel_dev` on the FounderOS Postgres (:25432) with `npm run db:local`, then starts the service on 127.0.0.1:3001 against it.

## Radar (S13, 2026-11-23)

- Free sources run in the `lab-radar` job (hourly: HN, Hugging Face models and spaces, GitHub, vendor feeds) and `lab-radar-daily` (07:00 `LAB_TZ`: Wikipedia pageviews, the spike or adopted rule, pruning). They fetch once per tick for every workspace and write each workspace's own rows (`lab_radar_items`, migration `fos_09_radar_items`).
- Priced sources are Go-started runs on `apify.radar_x`, `apify.radar_tiktok` and `apify.radar_producthunt` (`radar_x`, `radar_tiktok`, `radar_producthunt` kinds through the executor); with `PRODUCTHUNT_TOKEN` Product Hunt is read free in the hourly job instead.
- Recorded on 2026-11-23 while building the fixtures: Algolia answers 400 to a raw `>` in `numericFilters`, so every query string is built with `URLSearchParams`.
- Not yet checked live: the RSSHub routes `/anthropic/news` and `/meta/ai/blog` (needs `RSSHUB_URL`), Wikimedia with a real `LAB_CONTACT_URL`, the GitHub fake-star check with a real `GITHUB_TOKEN`, the Product Hunt GraphQL token path, and the three Apify actors' output against the documented fields (GladOS 05 §3.7 to §3.9).
- Two GladOS rules contradicted their own examples and were narrowed: the launch phrase's versioned-name clause is case-sensitive ("time by 96%" is not a version), and `real_examples` matches "Things Astra Can Do".

## Lint and zod 4 (W01-SEC-08a, 2026-11-25)

- **Lint:** ESLint 9 with typescript-eslint's `recommended` set and the type-aware promise rules (`no-floating-promises`, `no-misused-promises`, `await-thenable`) in `eslint.config.mjs`; `npm run lint` passes with `--max-warnings 0`. The one rule setting: `no-unused-vars` ignores `_`-prefixed names and rest siblings, which mark bindings unused on purpose. The CINTEL code it touched: unused imports and variables removed (`creators.service.ts`'s `inputUrl`, `analysis.worker.ts`'s `RATE_LIMIT_DELAY_MS`), two useless regex escapes, the workers' and RSS services' `any` pg-boss handles typed `PgBoss`, `analysis.worker.ts`'s dynamic `require()` made a static import (its fallback kept), and `post-normalizer.ts`'s file-wide disable replaced by one `RawItem` alias. Behaviour is unchanged.
- **zod 4** (4.6.7; GHSA-mrhx-c7xc-m3w5 has no fixed 3.x): two-argument `z.record`, `z.guid()` for ids (zod 4's `z.uuid()` refuses the non-RFC ids the fixtures use; `z.guid()` is zod 3's rule), `z.url()`, `z.iso.datetime()`, `.loose()`, `z.flattenError()`. zod's own message text in a 400 changes wording; nothing in Go matches on it.
- **JSON Schema:** `zod-to-json-schema` (a devDependency the gen files loaded at run time) is gone. `src/shared/utils/json-schema.ts` wraps zod 4's `z.toJSONSchema()` so the model schemas and `openapi.internal.yaml` are byte-identical to the old output (`test/lab/model-json-schema.test.ts`). `dist/` now loads only `dependencies`, so an `npm ci --omit=dev` image starts.
