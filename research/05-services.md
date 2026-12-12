# 05 Services research: OptimalEngine, CINTEL, MIOSA SDK

Date: 2026-11-22. Input to the FounderOS 2.0 build spec. Context: `ARCHITECTURE.md` §3 (Go is the only way in to OE, CINTEL and MIOSA) and §4 (data ownership).

Marks: **VERIFIED** = read in code or docs at the path given. **INFERRED** = reasoned from code, not run or confirmed against a live service. Nothing was built, installed or executed; sources were read with rg, sed and cat only.

Source roots (all under `/private/tmp/claude-501/-Users-brodyglanville--paradev-projects-glados/b9ab26d1-b9b0-4cb3-9e8e-c37bfa9b292a/scratchpad/src/`, shortened below):
- `OE/` = `OptimalEngine/` at commit `fa0668e` (Apache 2.0). Shallow clone.
- `CI/` = `contentintel/` at commit `1b6e146` (matches the brain audit). Shallow clone, 1 commit.
- `SDK/` = `miosa-typescript/`, package `@miosa/sdk` 2.0.6 (HEAD `bb1cab2` is a revert of a v2.0.7 sync).
- `GP/` = `glados-private/`.

---

## 1. OptimalEngine HTTP API

### 1.1 Where it lives and how it runs

| Fact | Detail | Mark |
|---|---|---|
| Router | `OE/lib/optimal_engine/api/router.ex` (Plug.Router, ~6,700 lines). Sub-routers: `authority_router.ex` (forwarded at `/api/authority`), `app_data_router.ex` (`/api/data`). Handler modules: `scope_api.ex`, `connectors_api.ex`, `imports_api.ex`, `session_api.ex`, `read_api.ex`, `sync_api.ex`, `viability_api.ex`, `analytics_api.ex`, `operating_api.ex`, `org_policy_api.ex`, `bundle_jobs_api.ex`, `setup_api.ex`. Route declarations come in two styles (`get "/x" do` and `get("/x", do: Mod.fun(conn))`), so a plain `rg 'get "'` undercounts. | VERIFIED |
| Route count | 313 routes, listed in `OE/docs/reference/api.md`, generated from the routers by `mix optimal.api.reference` and CI-checked against them. Every route is under `/api`. | VERIFIED |
| Server | `Plug.Cowboy`, `OE/lib/optimal_engine/api/endpoint.ex`. Default port **4200**, default interface `127.0.0.1`, idle timeout 180 s. The API is **off unless** `config :optimal_engine, :api, enabled: true`; the Docker image and compose enable it. | VERIFIED |
| Plug order | CORS, PathPlug, VersionPlug, ClientCompatibilityPlug, JSON parser (zip bodies pass through), AuthPlug, RateLimitPlug, WorkspaceAuthPlug, ConnectorScopePlug, PoolScopePlug, PermissionPlug, AuthorityPlug, dispatch. | VERIFIED `router.ex:62-108` |
| Compat guard | `ClientCompatibilityPlug` can answer **426 client_incompatible**. The generated Go client must send whatever version header it expects. Not read in detail. | VERIFIED exists, INFERRED impact (`api/client_compatibility_plug.ex`) |
| Storage | SQLite by default (`OPTIMAL_ENGINE_DB=/data/.optimal/index.db`); PostgreSQL optional (`OPTIMAL_STORE=postgres`, `OPTIMAL_POSTGRES_URL`). | VERIFIED `OE/deploy/env.example` |
| Embeddings and intent | Ollama (`OPTIMAL_OLLAMA_URL`, model `nomic-embed-text`, `config/config.exs:33-36`). Search degrades to full text when the embedder is down (`mode=auto`); `mode=hybrid` returns 503 `hybrid_unavailable`. | VERIFIED |
| SDK | TypeScript SDK at `OE/sdks/typescript/src` (`retrieval.ts` has `ask()` and `search()`; `workspace.ts`, `memory.ts`, `data.ts`, `surface.ts`, `render.ts`). Go has no SDK; FounderOS generates its own client. | VERIFIED |
| BusinessOS link | OE says its `/api/optimal/graph`, `/api/optimal/nodes`, `/api/optimal/nodes/:slug/files` exist so the Svelte components copied from BusinessOS keep working (`router.ex` comment "Phase 12.5"). BusinessOS `src/` (Go) has **no** reference to OE or :4200 in this checkout; its Svelte frontend talks to the engine URL directly (`frontend/.../EngineSection.svelte:157,270`). | VERIFIED for both sides |

So the Go side of "OE through Go" does not exist yet in BusinessOS. FounderOS must write it. INFERRED from the rg miss on `BusinessOS/src`.

### 1.2 Auth, tenancy, workspace selection

| Topic | Detail | Mark |
|---|---|---|
| Header | `Authorization: Bearer <key>` or `X-API-Key: <key>` (`api/auth_plug.ex`). Key shape `oe_<24 hex>_<secret 32+ chars>` (`deploy/env.example`). `docs/reference/api.md` says Bearer. | VERIFIED |
| Auth switch | `OPTIMAL_AUTH_REQUIRED` (true in image and compose; false only for bare `mix run` on loopback). With it false and no key, requests run as anonymous with operator rights. Binding beyond loopback with auth off is logged as an error, or refused with `OPTIMAL_REFUSE_OPEN_NETWORK=1`. | VERIFIED `api/endpoint.ex` |
| Bootstrap key | `OPTIMAL_BOOTSTRAP_KEY`, `OPTIMAL_BOOTSTRAP_TENANT` (default `default`), `OPTIMAL_BOOTSTRAP_SCOPES` (e.g. `read,write`), `OPTIMAL_BOOTSTRAP_WORKSPACES` (`*`). Idempotent at boot; changing the token rotates it. | VERIFIED |
| Mint keys | `POST /api/auth/keys` body `{name, scopes?, workspace_scope?, expires_at?, principal_id?, allowed_partitions?, allowed_security_labels?, permissions?}`; returns `{id, key, prefix}` once. Delegation only narrows: a minted key never exceeds its minter. `GET/DELETE /api/auth/keys`, `POST /api/auth/keys/:id/revoke`, `GET /api/auth/whoami`. | VERIFIED `router.ex:3537-3720` |
| Grants | `read`, `write`, `admin`, `topology:write`, `claims:review`, `connectors:write`, `data:admin`, `sync`, `authority:*`. Per-route grants are in the table in `docs/reference/api.md`. | VERIFIED |
| Tenant | Bound to the **key**, not chosen per request. The `tenant` query param on `/api/search` and `/api/workspaces` is only a default; the key's tenant wins for scoping (`retrieval_scope(conn)`). Cross-tenant workspaces answer 404, indistinguishable from absent. | VERIFIED `workspace_auth_plug.ex` moduledoc |
| Workspace | Chosen **per request** by `?workspace=<id>` (GET) or body `"workspace"` (POST); path `:id` on `/api/workspaces/:id*`. Default `default`. A key with a restricted `workspace_scope` that names none gets 400 `workspace_required`; one naming a workspace outside scope gets 403 `workspace_scope_denied`. | VERIFIED |
| Workspace creation | `POST /api/workspaces` body `{slug, name, description?, tenant?, organization?, external_id?}`. `external_id` is "the id another system knows it by"; `GET /api/workspaces?external_id=<x>` looks it up (all statuses; the active one is the binding); `external_id_taken` is a 409. This is the hook for mapping a FounderOS workspace id. | VERIFIED `router.ex:2224-2320` |
| Isolation model | Tenants (bound to keys) contain organizations contain workspaces. "Walled section per workspace": own directory, rows and search results. `share` policy (`PUT /api/workspaces/:id/share`) decides whether results show in org-wide views. | VERIFIED `docs/guides/miosa-managed-engine.md` |
| Per-agent keys | A key scoped with `workspace_scope: ["<ws>"]` and `read,write`. Principals (`POST /api/principals` kind `user|agent|service`) can be attached to keys. | VERIFIED |
| Rate limit | Per verified key bucket; unauthenticated requests share the peer IP bucket. Exempt: `/api/status`, `/api/health`, `/api/metrics/prometheus`. Limits not read. | VERIFIED exempt list; INFERRED limits |
| CORS | Set on every response (GET, OPTIONS). Not needed server to server. | VERIFIED |

### 1.3 Endpoint inventory, grouped by purpose

Grant in brackets. Everything is workspace-scoped unless marked (tenant).

**Search and retrieval**
- `GET /api/search` [read]: ranked contexts and memories. See 1.4.
- `GET /api/grep` [read]: chunk-level hybrid semantic plus literal match with the signal trace. Params `q, workspace, intent, scale (document|section|paragraph|chunk), modality, limit (default 25), literal, path, as_of`.
- `GET /api/read` [read]: one context by `uri` or `id` at tier `l0|l1|full` (default `l1`; falls back to the next fuller tier and says so in `served_tier`).
- `GET /api/federation/search` [read, tenant]: search across peer workspaces.
- `POST /api/assemble` [read]: tiered context assembly with budget-aware selection. `POST /api/reconstruct` [read] and `POST /api/reconstruct/:id/outcome` [write]: reconstructive recall.
- `GET /api/recall/{actions,who,when,where,owns}` [read]: five typed cued-recall questions, each runs the `/api/rag` flow.
- `GET /api/l0`, `GET /api/boot`, `GET /api/brief`, `GET /api/profile`, `GET /api/context-health`: context cache, agent boot packet, workspace profile.

**Ask or answer with citations**
- `POST /api/rag` [read]: end-to-end retrieval envelope. See 1.5.
- `GET /api/rag/stream` [read]: SSE version of the same flow. See 1.5.
- `POST /api/render/context`, `GET /api/render/specs` [read]: audience-matched context for a render spec. The calling agent still generates the output.
- `GET /api/wiki`, `GET /api/wiki/:slug`, `GET /api/wiki/stale`, `GET /api/wiki/contradictions`, `POST /api/wiki/curate`: curated Tier-3 wiki pages (the "wiki-first" hit in RAG).

**Ingest and sources**
- `POST /api/ingest` [write]: text signal. See 1.8.
- `POST /api/assets` [write]: multimodal file (PDF, audio, image) through the governed asset path.
- `POST /api/batch/import/{signals,memories}` [write]; `GET /api/batch/export/{signals,memories,workspace}` [read].
- `GET/POST /api/connectors`, `GET/PATCH/DELETE /api/connectors/:id`, `POST /api/connectors/:id/run`: pull connectors (20 adapters).
- `POST /api/import/notion` (zip upload or `{source_url}`), `GET /api/import/notion/:job_id`, `GET /api/import/notion/tree`.
- `POST /api/sessions/commit`, `GET /api/sessions`, `GET /api/sessions/:id`: commit a finished chat transcript. It becomes a source package, an episode, a searchable context at `optimal://<ws>/sessions/<id>`, and pending claims for review (`lib/optimal_engine/chat_session.ex`; limits 1,000 messages, 1 MB text, 50 learned items per call). **This is how FounderOS chats feed the brain.**
- `POST /api/reindex`, `POST /api/maintenance/index` [admin].

**Files and brain files**
- There is **no dedicated "brain file" upload route**. Text goes to `/api/ingest`; binary files go to `/api/assets` (JSON body `{filename, content_base64, workspace}` or server-side `{path}`; `path` is gated by `server_path_allowed`, so use base64 from Go). `router.ex:4844-4870`.
- `GET /api/optimal/nodes/:slug/files` [read]: drill-down file tree `{files:[{name,path,is_dir,size,children?}]}`.
- The Engine can project a workspace to markdown folders (`docs/guides/workspace-filesystem.md`); the DB stays canonical. `POST /api/topology/import`, `GET /api/topology/export` [admin].
- Bundles: `POST /api/workspaces/:id/bundle`, `POST /api/bundles/jobs/{export,import}`, `GET /api/bundles/jobs`, `GET/DELETE /api/bundles/:name`, `POST /api/bundles/import` [admin].

**Topology, graph and nodes** (what the Knowledge tree can draw): see 1.6.
- `GET /api/graph`, `/api/graph/{hubs,triangles,clusters,reflect}`, `GET /api/node/:node_id`.
- `GET /api/optimal/graph`, `GET /api/optimal/nodes`, `GET /api/workspace`.
- `POST /api/nodes` [topology:write] (`{name, kind, ...}`; kinds come from `OptimalEngine.Topology.Node.kinds/0`), `GET /api/signals/:id`, `GET /api/entities*`, `POST /api/entities`, `POST /api/entities/:id/merge`, `POST /api/entity-mentions`, `POST /api/entity-relationships`.
- Org structure: `GET/POST /api/organizations` (tenant), `GET /api/architectures[/:id]`.

**Memory**
- `POST /api/memory/remember` [write] body `{content, workspace, is_static?, audience?, citation_uri?, source_chunk_id?, metadata?, security_labels?, partition_ids?, access_policy_id?}` plus gate options `force, gate_threshold, salience_floor, skip_threshold, update_threshold`.
- `POST /api/memory`, `GET /api/memory` (also `type=memory` on `/api/search`), `GET/DELETE /api/memory/:id`, `POST /api/memory/:id/{update,extend,derive,forget,promote}`, `GET /api/memory/:id/{versions,relations}`, `POST /api/memory/consolidate`, `POST /api/memory/embeddings/rebuild`.
- Governed memory core: `POST /api/memory-core/active-pools` (+ `/:id/{retrieve,observations,refresh-context,close}`), `GET /api/memory-core/claims[/:id]`, `POST /api/memory-core/claims/:id/{promote,reject}` [claims:review], `GET /api/memory-core/claim-review`.
- `GET/POST /api/loops`, `POST /api/loops/:id/{close,drop,reopen}`, `GET /api/rhythm/*`: open loops and daily/weekly notes.

**Workspaces and tenancy**
- `GET/POST /api/workspaces`, `GET/PATCH /api/workspaces/:id`, `POST /api/workspaces/:id/archive`, `GET/PATCH /api/workspaces/:id/config`, `PUT /api/workspaces/:id/share`.
- `GET /api/scope`, `GET/POST /api/federation/peers`, `GET/POST /api/principals`, `GET/POST/DELETE /api/auth/keys`, `GET/PUT/DELETE /api/org-section`, `GET /api/org-policy`.
- Authority (grants, requests, approvals, evidence): `/api/authority/*`, 40 routes. Relevant to FounderOS approvals only if the Go approvals feature wants OE's signed evidence. Not needed for v1. INFERRED.
- App data (a document-DB inside OE): `/api/data/collections*`, `/api/data/transactions`, `/api/data/changes/stream` (SSE). **Out of scope**: the ownership rule in ARCHITECTURE §4 keeps app state in Go Postgres.

**Health and ops**
- `GET /api/health` [read, tenant]: liveness and readiness, `{status, live, ok?, release, degraded, warnings}`. `?full=true` runs 10 diagnostic checks for one workspace. Exempt from rate limits. With `OPTIMAL_AUTH_REQUIRED=true` it needs a key, so the Go health probe must send one.
- `GET /api/status`, `GET /api/version`, `GET /api/stats`, `GET /api/metrics`, `GET /api/metrics/prometheus` [admin], `GET /api/storage` (usage vs size profile), `GET /api/jobs`, `GET /api/jobs/dead`, `POST /api/jobs/dead/:id/replay`, `GET /api/maintenance/log`, `POST /api/backup`, `GET/POST /api/backup/offsite*`.

**Subscriptions and push**
- `GET/POST /api/subscriptions`, `.../:id/{pause,resume,test-webhook}`, `DELETE`, `GET /api/surface/stream` (SSE), `POST /api/surface/test`. Webhook or SSE push of engine events. Event names not read. Useful for "index finished" notifications; INFERRED.

**Sync and replication**: `/api/sync/*` (11 routes) and `/api/storage/workspaces/:id/{policy,mutations,cursors}`. Local-to-managed sync through a MIOSA relay. Not needed for v1.

### 1.4 Search: request and response

`GET /api/search` (`router.ex:294-466`, `format_search_results` at `6644`).

Request query params:

| Param | Meaning | Default |
|---|---|---|
| `q` | query text. Empty q returns `{results: [], total 0}` | none |
| `workspace` | workspace id | `default` |
| `limit`, `offset` | page window (`Pagination.parse`); fetch cap 200 | limit 10 |
| `mode` | `lexical`, `hybrid` (503 if no vector hop) or `auto` | `auto` |
| `content` | `full` or `snippet` (first 600 bytes plus `l0_abstract`) | `full` |
| `type` | `memory` searches the memory store only | contexts and memories |
| `as_of` | ISO 8601 instant the time decay measures against; bad value is 400 | now |
| `memory_search_mode` | `hybrid` etc. | `hybrid` |

Response:
```
{ "query": "...",
  "results": [ { id, title, node, genre, uri, content, content_truncated, l0_abstract,
                 sn_ratio, score, workspace_id, metadata, inherited, source_workspace_id } ],
  "pagination": { total, offset, limit, ... } }
```
- `uri` is an `optimal://<workspace>/<path>` address. It is the citation key and the argument to `GET /api/read`.
- `inherited: true` marks org-policy hits mixed in from the org section. The Go layer should surface or filter these deliberately.
- Order is deterministic (score, then uri, then id). Duplicate URIs and cross-ref copies collapse to one hit.
- A key whose grants hide rows gets a full page of what it may see; hidden rows are not counted. Errors: 400 bad `as_of` or `mode`; 503 `busy` with `Retry-After: 1`; 503 `hybrid_unavailable`; 500 `search_failed` with a ref id.
- VERIFIED. Latency is not measured here; "instant" is UNVERIFIED.

### 1.5 Ask and answer with citations

`POST /api/rag` (`router.ex:1649`). Body: `{query (required), workspace, format (markdown|plain|claude|openai), bandwidth (small|medium|large), audience, as_of, skip_intent, skip_wiki, hybrid_limit, memory_limit, strategy (tiered|reconstructive|hybrid), reconstruction_steps, reconstruction_tokens, context_package (bool)}`.

Response (`lib/optimal_engine/retrieval/rag.ex` moduledoc):
```
{ source: "wiki" | "chunks" | "memory" | "empty" | "context_package",
  envelope: { body, format, sources: ["optimal://...", ...], warnings: [] },
  trace: { intent, wiki_hit?, n_candidates, n_delivered, truncated?, elapsed_ms },
  context_package?: {...} }   // when context_package:true
```
- **The Engine does not write the answer.** `envelope.body` is rendered, token-budgeted context: wiki page text or cited chunks (`{{cite: uri}}` markers per section, `retrieval/deliver.ex`), and `sources` is a flat list of URI strings. "Ask with citations" therefore needs an LLM call somewhere else (the Go layer or the agent runtime) that takes `envelope.body` as context and cites `sources`. VERIFIED from `rag.ex`, `deliver.ex`; the absence of any answer-generation step is INFERRED from reading the pipeline (IntentAnalyzer uses Ollama only to analyse the question).
- Governed recall: `context_package:true` routes through the Memory Core coordinator. The auth envelope (actor, partitions, labels) is derived server-side from the key; body-supplied values are ignored.
- Error mapping: 400 `query is required` or bad `as_of`; 502 on search failure.

`GET /api/rag/stream` (`router.ex:1715`): SSE. Params `query` (required), `workspace`, `audience`, `format`, `bandwidth`, `as_of`. Events in order, from the route comment: `intent`, `wiki_hit` (if wiki), `chunks` (if hybrid), `composing`, then **`envelope`** (the same envelope object) and **`done`** `{elapsed_ms, source}`; or `error` `{error, ref?}`. The `envelope` and `done` and `error` events are VERIFIED in `rag_stream_loop` (`router.ex:5696-5714`); the earlier stage names are from the route comment only. The stream carries pipeline progress, not LLM tokens.

### 1.6 Graph and topology shapes (what the Knowledge tree can draw)

**`GET /api/graph?workspace=&limit=&offset=`** (`router.ex:144`; limit at most 200; without limit the whole workspace returns):
```
{ workspace_id,
  contexts: [ { id, title, node, type, genre, sn_ratio, modified_at, l0_abstract, uri } ],
  edges:    [ { source: <context id>, target: <context id>, entity: <shared entity name>, ... } ],
  entities: [ ... top entities ],
  nodes:    [ { node: <slug>, context_count, last_modified } ],
  stats:    { context_count, edge_count, entity_count },
  pagination }
```
Edges are "visual" edges: two contexts joined by a shared entity name (`fetch_visual_edges`, `router.ex:5816-5823`). They are co-occurrence links, not typed relations.

**`GET /api/optimal/graph?workspace=`** (the shape the BusinessOS Svelte graph expects):
```
{ entities: [ { name, type (default "concept"), connections } ],
  edges:    [ { source: <entity name>, target: <entity name>, relation: "related_to", weight: min(shared,5.0) } ],
  stats:    { entity_count, edge_count, edge_types } }
```
`relation` is always the literal `related_to` in this route (`router.ex:6088-6115`). So **this endpoint cannot draw typed edges.**

**`GET /api/optimal/nodes?workspace=`**: `{ nodes: [ { slug, name, type (node kind), signal_count } ] }` (flat, one level).
**`GET /api/workspace?workspace=`**: `{ nodes: [ { id, slug, name, kind, parent_id, style, status, signal_count } ] }`, the full node forest as a flat list with `parent_id`; the client builds the tree. This is the best source for hierarchy (company, department, project, person nodes) because it has `parent_id` and `kind`.
**`GET /api/optimal/nodes/:slug/files?workspace=`**: `{ files: [ { name, path, is_dir, size, children? } ] }`.
**`GET /api/node/:node_id`**: `{ node, workspace_id, contexts, edges }`, a subgraph for one node.
**`GET /api/graph/hubs|triangles|clusters|reflect`**: graph analytics. Hubs (degree above 2 sigma), open triangles (max 100), connected components, co-occurrence gaps.
**`GET /api/signals/:id`**: everything the engine knows about one item: 4-scale chunks, entities, classification, intent, wiki citations. For a drill-down panel.
**`GET /api/entities/:id`, `/history`, `/projection`; `GET /api/entities/quality|review`**: entity records and review queues.

What this means for `GET /graph?view=knowledge` in Go (INFERRED): OE supplies **departments and knowledge nodes** from `/api/workspace` (kind plus parent_id), **knowledge-to-knowledge links** from `/api/graph` edges (shared entity) and **sources** from `contexts[].uri` and `/api/optimal/nodes/:slug/files`. It does **not** know agents, skills, computers or app users (it has `person` nodes for knowledge subjects only); Go joins those from its own tables. "Skill reads knowledge" edges must come from Go, either from skill-file indexing (ARCHITECTURE §4 says skill files are indexed in OE) or from retrieval logs. Node `kind` is one of `unit, team, project, entity, domain, department, operation, learning, person, product, partnership, context`, with style `internal, external, mixed` (VERIFIED `OE/lib/optimal_engine/topology/node.ex:70-84`). Node id defaults to `{tenant}:{workspace}:{slug}`. Department and person nodes exist natively, so the Knowledge tree top levels can come from OE.

### 1.7 Which endpoint powers "instant search anything in a chat, with cited sources"

Recommendation (INFERRED design on VERIFIED endpoints):
1. **Type-ahead and result list: `GET /api/search?q=&workspace=&content=snippet&limit=8&mode=auto`.** Cheap, deterministic, returns `uri`, `title`, `l0_abstract`, `score` per hit. Each hit is a ready citation chip. Open a citation with `GET /api/read?uri=&tier=full`.
2. **"Ask the brain" answer: `GET /api/rag/stream`** (or `POST /api/rag`) to get `envelope.body` plus `sources`, then the Go chat service calls the model with that context and returns the answer with `sources` as citations. Use `strategy=tiered` for speed; `reconstructive` and `context_package:true` cost more.
3. **Chat memory-in: `POST /api/sessions/commit`** on chat end, so conversations become searchable and review-queued.

Do not use `/api/grep` for this; it returns 200-character snippets without document-level citation fields.
Open item: end-to-end latency with and without Ollama is not measured. Without the vector hop the path is lexical only. Plan a benchmark before promising "instant".

### 1.8 Ingest options

| Source | Route | Notes | Mark |
|---|---|---|---|
| Text, notes, transcripts | `POST /api/ingest` body `{text (required), workspace, genre, title, node, extract_claims?, source_id?, write_files?, occurred_at? (ISO date or datetime; a bare date is noon UTC)}`. Response `{ok, signal_id, genre, type, entities, source_package_id}`. | `router.ex:4006-4096` | VERIFIED |
| File upload (pdf, audio, image) | `POST /api/assets` `{filename, content_base64, workspace}`; optional `adapter_id` (e.g. `openai_whisper`, the command is the server's). Raw multipart upload is not offered. | `router.ex:2800-2870, 4844` | VERIFIED |
| Zip upload | `POST /api/import/notion` with `Content-Type: application/zip`, streamed to disk, 202 plus job id, `Idempotency-Key` header supported. Notion export only. | `api/imports_api.ex` | VERIFIED |
| Website URL | **No crawler or "ingest this URL" route exists.** `source_url` on `/api/import/notion` downloads an export archive, not a web page (`Imports.Fetch`). Confluence adapter takes an Atlassian site URL for credentials only. To ingest a website, Go or a MIOSA worker must fetch and clean the page, then call `/api/ingest` with `title` and `source_id` set to the URL. | rg for crawl/scrape in `OE/lib` found nothing relevant | INFERRED (absence) |
| Connectors (20) | `gmail, drive, notion, slack, teams, zoom, hubspot, salesforce, github, linear, jira, confluence, dropbox, onedrive, go_high_level, stripe, beehiiv, jot_form, fathom, sources_folder`. Create with `POST /api/connectors` `{kind, config, workspace}` then `POST /api/connectors/:id/run`. `PullScheduler` schedules pulls. Credentials are encrypted at rest with `CONNECTOR_KEY`. | `OE/docs/guides/connectors.md` | VERIFIED |
| Chat transcripts | `POST /api/sessions/commit` | see above | VERIFIED |
| Memories | `POST /api/memory/remember` | gated for novelty and salience; may skip or update instead of insert | VERIFIED |

### 1.9 Config and env (values not recorded)

From `OE/deploy/env.example`: `OPTIMAL_API_PORT` (4200), `OPTIMAL_API_BIND`, `OPTIMAL_AUTH_REQUIRED`, `OPTIMAL_REFUSE_OPEN_NETWORK`, `OPTIMAL_OPEN_NETWORK_ACKNOWLEDGED`, `OPTIMAL_BOOTSTRAP_KEY|TENANT|SCOPES|WORKSPACES`, `OPTIMAL_ENGINE_API_KEY` (health check), `OPTIMAL_ENGINE_ROOT`, `OPTIMAL_ENGINE_DB`, `OPTIMAL_ENGINE_CACHE`, `OPTIMAL_RELEASE_CHANNEL`, `OPTIMAL_AUTHORITY_KEY` (64 hex), `CONNECTOR_KEY` (hex), `RELEASE_COOKIE`, `OPTIMAL_OLLAMA_URL`, `OPTIMAL_KNOWLEDGE_BACKEND`, `OPTIMAL_STORE=postgres` plus `OPTIMAL_POSTGRES_URL|SCHEMA`, `OPTIMAL_S3_*` and `OPTIMAL_ASSET_STORAGE=s3`, `OPTIMAL_BACKUP_KEY`, `OPTIMAL_OFFSITE_BACKUP_INTERVAL_MS`, optional NATS, Valkey, Qdrant (not read by any feature yet), OpenBao. Deploy files: `OE/deploy/docker-compose.yml`, `Dockerfile.engine`, `OE/deploy/miosa-template/` (build a release and run it as a MIOSA managed engine).

Deployment modes and the managed engine (`OE/docs/guides/miosa-managed-engine.md`): one org Engine per organization is **Planned, not built**; the template today starts one workspace Engine. Scale-to-zero, one-command resize and channel upgrades are Planned. VERIFIED.

### 1.10 Integration contract FounderOS 2.0 should spec (OptimalEngine)

- One OE instance per FounderOS org (company), one OE **workspace per FounderOS workspace**. Create it with `POST /api/workspaces {slug: "fos-<id>", name, external_id: "<FounderOS workspace id>"}` and look it up with `GET /api/workspaces?external_id=`. Store the OE workspace id in the Go registry.
- Go holds one admin key (secret, server only). Optionally mint a `workspace_scope`-restricted key per workspace (`POST /api/auth/keys`) so a bug in Go cannot read across workspaces. Use the restricted key for all request-path calls.
- Go exposes, behind its own auth and roles: `GET /brain/search`, `GET /brain/read`, `POST /brain/ask` (SSE), `POST /brain/ingest/text|file|url`, `GET /brain/nodes`, `GET /graph?view=knowledge`. Each translates to the OE call above and injects `workspace` and the key. The React app never sees the OE URL or key.
- Citation contract to the UI: `{uri, title, l0_abstract, score, workspace_id, inherited}`; opening a citation calls `/api/read?tier=full`.
- Chat answer path: Go calls `/api/rag/stream` (or `/api/rag`), calls the chosen model with `envelope.body`, streams tokens to the UI, returns `sources`. Model gateway is open decision D5.
- Memory path: Go calls `/api/sessions/commit` when a chat ends, with `correlation_id` for retry safety.
- Ingest path: text to `/api/ingest`; files to `/api/assets` (base64); website URL handled in Go by fetch, clean and `/api/ingest`; connectors through `/api/connectors` mapped onto the Connections module.
- Health: Go polls `/api/health` (needs a key when auth is on) and reports Connected or Not configured honestly. Show `degraded` and `warnings`, especially embedder down.
- Pin a generated client from `OE/docs/reference/api.md` per release. CI check: fetch `/api/version` and compare.

### 1.11 Risks (OptimalEngine)

1. **No LLM answer in OE.** "Cited answers" need a Go-side model call; instant search is fine, answers are not instant.
2. **Ollama dependency** for embeddings and intent. No Ollama: lexical only, `mode=hybrid` fails 503. FounderOS must ship or host an embedder (or point OE at one).
3. **Graph is shallow.** Edges are shared-entity co-occurrence; `relation` is always `related_to`. Typed edges (agent uses skill, skill reads knowledge) must come from Go.
4. **No URL ingest, no multipart upload.** Both are Go work.
5. **Unbuilt managed mode.** Multi-tenant per-org engines on MIOSA are Planned. Decide one engine per FounderOS install (self-host) versus one for all customers (needs the wall to hold; keys are the only boundary).
6. **Auth default is permissive for local runs.** Anonymous mode grants operator rights; the Electron bundle must force `OPTIMAL_AUTH_REQUIRED=true` even on loopback.
7. **Surface size.** 313 routes, many admin and authority features. Expose a small allow-list through Go; do not proxy `/api/*` wholesale.
8. **Version drift.** OE moves fast (this checkout is a shallow clone at `fa0668e`); the 426 `client_incompatible` guard exists. Pin and test.
9. **Elixir runtime** inside an Electron bundle: release build size and process supervision are unspecced. BusinessOS already bundles it (`optimal-engine/`); not inspected here.

---

## 2. CINTEL backend (contentintel)

Audit source: `~/Desktop/brain/Knowledge/content-intel/cintel/` (README plus 01 to 07), dated 2026-09-19, same commit. Points below marked VERIFIED were re-read in code. Where the audit and the code disagree, the code is reported.

### 2.1 Architecture

Three tiers (VERIFIED `CI/README.md`, `CI/docs/ARCHITECTURE.md`, directory listing):

| Dir | What it is |
|---|---|
| `CI/frontend/` | React 18 + Vite app. Hosted on Vercel (`CI/vercel.json`). 41 files call `supabase.from(...)` directly; the browser reads and writes tables through PostgREST with the user JWT and RLS. |
| `CI/backend/` | NestJS 10 on Fastify. Port 3001, global prefix `api/v1` (`backend/src/main.ts`). Modules: `ai, auth, creators, export, health, import, jobs, rss, scoring, scraping, suggestions, supabase`. pg-boss queue and cron over Postgres (`DATABASE_URL`). Railway Docker deploy (`CI/railway.toml`, `backend/Dockerfile`). |
| `CI/supabase/` | Postgres with RLS, Auth, Realtime, 110 migrations, 25 Deno edge functions. |
| `CI/api/` | Vercel serverless handlers: `discover.ts` (feed discovery, blocks private hosts), `feeds/[id].ts`, `opml/{import,export}.ts`, `health.ts`. |

Mid-migration from edge functions plus pg_cron to NestJS plus pg-boss. Commit `1b6e146` (2026-02-22) unscheduled all 16 pg_cron jobs that called edge functions, "the NestJS backend owns all scheduling from Sprint 07 forward". Three edge functions proxy to the backend through `BACKEND_URL` (`fetch-rss`, `scrape-trigger`, `daily-report`). `create-checkout`, `stripe-webhook`, `chat-agent` stay in edge (audit; not re-verified).

### 2.2 Backend HTTP inventory (VERIFIED by rg on `@Controller`/`@Get|@Post`)

Complete list. Prefix `/api/v1`.

| Method and path | Guard | Does |
|---|---|---|
| `GET /health` | none | liveness |
| `GET /health/details` | `ServiceRoleGuard` (`X-Internal-Key`) | full checks and version |
| `POST /scrape` | `AuthGuard` (Supabase JWT); throttle 5/min | body `{workspace_id, creator_id, platform, handle, limit}`; checks `workspace_members`; enqueues pg-boss `scrape` (retry 3, expire 600 s); 202 `{jobId, message, queuedAt}` |
| `POST /feeds/fetch` | `WorkspaceAuthGuard` (JWT plus `x-workspace-id` plus membership) | fetch RSS now |
| `GET /feeds/status` | `WorkspaceAuthGuard` | feed status |
| `POST /creators/fuzzy-match` | `AuthGuard` | creator dedup |
| `POST /scoring/posts/:postId/recalculate` | `AuthGuard` | rescore a post |
| `POST /scoring/workspaces/:workspaceId/recalculate` | `AuthGuard` | rescore a workspace |
| `GET /scoring/workspaces/:workspaceId/trends` | `AuthGuard` | topic velocity |
| `POST /import/parse` | `AuthGuard` | parse bulk or OPML import |
| `POST /suggestions/next-action` | `AuthGuard` | next action suggestion |
| `POST /export` | `AuthGuard` | PDF, CSV, JSON export |
| `POST /chat/stream` | `AuthGuard`; throttle 20/min | SSE research agent. Body `{workspace_id, messages[]}`; Gemini tool loop; per-workspace Gemini key from `workspace_secrets` (`get_workspace_secret(…, "ai_gateway_key")`) else `GEMINI_API_KEY` |

That is **12 routes**. Request body details beyond the above were not read. VERIFIED.

**The frontend calls routes the backend does not have.** `CI/frontend/src/lib/apiClient.ts:181-224` calls `/api/v1/analyze`, `/enrich`, `/transcript`, `/reports/daily`, `/insights`, `/rss/fetch`, `/scores/signals`, `/scores/bundle`, `/import/bulk`. No handler string for any of these exists in `backend/src` (rg). The edge function `daily-report` proxies to `/api/v1/ai/report`, also absent. The workers `analysis` (queue `"analysis"`), `insights` and `daily-report` exist, but nothing in `backend/src` enqueues `analysis` or `insights` (`boss.send` appears once, in `scraping.controller.ts:94`), and their comments say "called from HTTP endpoints" that were not written. `QUEUE_NAMES.AI_ANALYZE = "ai-analyze"` in `config/constants.ts` does not match the worker's `"analysis"`. VERIFIED facts; the conclusion (**analysis, insights and enrichment-by-HTTP are unreachable in this commit**) is INFERRED. With the pg_cron jobs unscheduled in the same commit, the automated analyse step has no live trigger. Needs a live check before anyone relies on it.

### 2.3 Workers and jobs (pg-boss)

Queues (`backend/src/config/constants.ts`): `scrape, enrichment, transcript, ai-analyze, rss-fetch, scoring, export`. Retry 3 with backoff, expire 600 s, retain 24 h.

| Worker | Schedule (cron) | Status |
|---|---|---|
| `ScrapeWorker` (`scraping/scrape.worker.ts`) | every 6 h, plus on-demand from `POST /scrape` | Reachable. Apify actors per platform. |
| `EnrichmentWorker` | every 15 min | Scheduled. |
| `TranscriptWorker` | every 5 min | Scheduled. |
| `FeedWorker` and `feed-coordinator.service.ts` | hourly and every 15 min | Scheduled. |
| `ScoringWorker` | every 30 min | Scheduled. |
| `DailyReportWorker` (`ai/daily-report.worker.ts`) | 06:00 UTC | Scheduled (`boss.schedule`). |
| `AnalysisWorker`, `InsightsWorker` | none | Registered consumers with no producer in this repo. |

Per-plan scrape size (`POSTS_PER_SCRAPE`): free 15, starter and operator 30, pro 50, business and analyst 100, enterprise 500. VERIFIED.

### 2.4 Data model (tables)

Per audit `01-data-model.md` (110 migrations; not re-counted in full): `workspaces, workspace_members, workspace_secrets, user_profiles, creators, posts, posts_archive, post_comments, content_analysis, signals, signal_feeds, signal_niches, niches, signal_scores, bundles, bundle_feeds, collections, collection_items, links, captured_posts, rss_sources, viral_playbooks, content_drops, daily_reports, deck_configs, export_history, chat_conversations, chat_messages, analysis_queue, enrichment_queue, transcript_queue, scrape_jobs, pipeline_runs, plans, subscriptions, credit_transactions, usage_records`. There is also a block of unrelated research and entity tables (`entities, persons, vc_firms, funders, ...`).

Facts that matter for Content Lab (audit, with the code points I re-checked):
- Enums: platform (youtube, instagram, tiktok, twitter, linkedin, facebook), content_type, hook_style (10), sentiment. `analyzed_by` defaults to `'gpt-4o'` while the model is Gemini (`gemini.service.ts:17` `DEFAULT_MODEL = "gemini-2.0-flash"`, via Google's OpenAI-compatible endpoint). VERIFIED.
- `creators.follower_count` is overwritten on each scrape; no history. `viral_playbooks` has no writer. `content_drops` generates idea sets, not a scheduler. No embeddings anywhere. No brand, ICP or voice layer. Audit gaps 1 to 16 (`06-known-gaps.md`).
- Every content table has `workspace_id` with RLS, except `viral_playbooks` (tenancy through `post_id`). `workspaces.settings` is an unused JSONB.
- Planned (**not built**): brand profile, voice corpus, script engine, re-grounded ideas (`07-planned-architecture.md`).

### 2.5 External providers and env vars

| Provider | Use | Env | Mark |
|---|---|---|---|
| Supabase | Postgres, Auth, RLS, Realtime, edge | backend: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `DATABASE_URL` (pg-boss, direct connection). Frontend: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_PROJECT_ID` | VERIFIED |
| Apify | scraping, six platforms | backend `APIFY_TOKEN`; edge functions `APIFY_API_TOKEN` | VERIFIED (name differs, see risks) |
| Apify actors | `apify/instagram-post-scraper`, `streamers/youtube-scraper`, `clockworks/tiktok-scraper`, `apidojo/tweet-scraper`, `harvestapi/linkedin-profile-posts`, `apify/facebook-posts-scraper`. Poll `api.apify.com/v2/actor-runs`. | `backend/src/modules/scraping/apify.service.ts:17-66` | VERIFIED |
| Gemini 2.0 Flash | analysis, chat, reports, insights | `GEMINI_API_KEY`, or per workspace `workspace_secrets.ai_gateway_key` | VERIFIED |
| YouTube transcripts | youtubei.js first, RapidAPI `youtube-transcript3` fallback. **Edge function only**, not in the NestJS backend. | `RAPIDAPI_KEY` | VERIFIED `supabase/functions/fetch-transcript/index.ts:21-60,283` |
| TikTok and Reels transcripts | none. Actors run with `shouldDownloadVideos:false`; no speech-to-text provider anywhere in CINTEL. GladOS found the same (`GP/docs/projects/content-lab/SPEC.md` row 4). | n/a | VERIFIED by rg (no whisper/assembly/deepgram match) |
| RSSHub | RSS and social feeds. Self-hosted container in compose; falls back to `https://rsshub.app`. | `RSSHUB_URL` (backend), `RSSHUB_BASE_URL` (.env.example) | VERIFIED |
| Stripe | billing, credit packs | in edge functions (`create-checkout`, `stripe-webhook`); keys not read | VERIFIED exist, keys UNVERIFIED |
| Service auth | `INTERNAL_API_KEY` (min 32 chars) with header `X-Internal-Key` | VERIFIED |
| Other | `CORS_ORIGIN`, `PORT`, `NODE_ENV`, `ADMIN_API_TOKEN` (in `.env.example`, no backend reader found), `BACKEND_URL` (edge to backend) | VERIFIED |

Config drift: `.env.example` lists `APIFY_API_TOKEN` and `VITE_BACKEND_URL` but omits `INTERNAL_API_KEY`, `SUPABASE_ANON_KEY`, `CORS_ORIGIN`, `DATABASE_URL` and `APIFY_TOKEN`, all of which the backend validates or reads (`backend/src/config/env.validation.ts`). `docker-compose.yml` uses `${APIFY_TOKEN}`. `GEMINI_API_KEY` is optional in the zod schema but `getOrThrow` in `GeminiService`. VERIFIED. A backend started from `.env.example` alone fails validation.

### 2.6 Auth and multi-tenant model

- **Users**: Supabase Auth. `AuthGuard` takes `Authorization: Bearer <supabase user JWT>` and calls `supabase.auth.getUser(token)` with the service-role client (`backend/src/modules/auth/auth.guard.ts`). `WorkspaceAuthGuard` adds header `x-workspace-id` and checks `workspace_members(workspace_id, user_id)` (`backend/src/shared/guards/workspace-auth.guard.ts`). VERIFIED.
- **Tenant** = `workspaces` row. RLS on `workspace_id` on every content table; members in `workspace_members` (role column). The backend uses the **service-role** client and checks membership by hand in controllers, so RLS does not protect backend code paths. VERIFIED (`scraping.controller.ts:62-76`, `chat.controller.ts:100-110`).
- **Service to service**: only `ServiceRoleGuard` (`X-Internal-Key`, compare against `INTERNAL_API_KEY`), and it is applied **only** to `GET /health/details`. No business route accepts it. VERIFIED by rg. This is the central problem for the FounderOS bridge.
- **Plans and credits**: `plans`, `subscriptions`, `credit_transactions`, `usage_records`; Free 5 signals, 50 credits; Operator $49: 100 signals, 3,000 credits; Analyst $169: 500, 20,000 (audit, `02-pipeline.md`). Credit gating via `shared/utils/credit-utils.ts` in analysis, insights, daily report, chat and feed workers; pay-as-you-go $0.05 per credit (audit).

### 2.7 Deployment

| Piece | Where | Mark |
|---|---|---|
| Frontend | Vercel, `vercel.json` builds `frontend/` | VERIFIED |
| Backend | Railway Docker (`railway.toml`: `startCommand node dist/main`, health `/api/v1/health`, 30 s, restart on failure max 3) | VERIFIED |
| Local | `docker-compose.yml`: `api` (3001) and `rsshub` (1200); the DB is remote Supabase, not in the compose file | VERIFIED |
| CI | `.github/workflows/backend-ci.yml`, `frontend-ci.yml` | VERIFIED exist |
| Tests | audit says 930+ tests; not re-counted | audit |
| Data plane | Supabase cloud project. A self-host or Docker-only story for Supabase is **not documented**, and "Postgres/Supabase" in ARCHITECTURE §2 is not a plain Postgres dependency: RLS policies call `auth.uid()`, RPC `get_workspace_secret`, Realtime, edge functions | INFERRED from usage |

### 2.8 What is real and what is stub

Real (VERIFIED in code): six-platform Apify scrape worker; RSS feed worker; scoring (`viral_score` in shared edge code, `performance_score` as Postgres trigger); Gemini chat agent with SSE; credit gating; workspace RLS; Stripe checkout and webhook (edge); export.

Stub, dead or unreachable: backend analysis and insights (no producer, 2.2); `viral_playbooks` (no writer); `content_drops` (documented as a scheduler, ships as idea generation); follower history (none); feedback metrics on `content_drops` (never written); playbook and script generation (planned only); frontend calls to nine non-existent routes; edge-function analysis stage left without cron. TikTok and Reels transcription (none). Audit items 1 to 16 apply unchanged.

### 2.9 How GladOS planned to use CINTEL (glados-private)

Files: `GP/docs/projects/content-lab/SPEC.md` (425 lines, 2026-10-10), `CONTRACT.md`, `TASKS.md`, `BUILD-REPORT.md`, `v2/` (`SPEC.md`, `CONTRACT.md`, `SETUP.md`, `LIVE-CHECKS.md`, `BUILD-REPORT.md`, `spec/01..09`), and `GP/docs/PROJECTS.md` S3. Code: `GP/lib/lab/` (about 45 modules: `apify-client.ts, normalize.ts, measures.ts, dissect.ts, distill.ts, trends.ts, ideas.ts, scripts.ts, spend.ts, gate.ts, sync.ts, transcribe.ts, radar/, ledger/ ...`).

- **GladOS did not call the CINTEL backend.** It read the CINTEL repo and brain audit as design input and **ported** field maps and formulas into its own TypeScript and SQLite: `lib/lab/normalize.ts` ("field maps ported from CINTEL's postNormalizer"), `lib/lab/measures.ts` (breakout and timing rules, "CINTEL's rule as the base"). Actor ids and `buildInput` shapes were copied from `apifyConfig.ts`; v2 later found three of five disagree with current Apify schemas (`v2/spec/04-measures.md:79`). VERIFIED.
- Its own data model: 19 `lab_*` tables in SQLite (`lab_sources, lab_posts, lab_post_metrics, lab_creator_snapshots, lab_transcripts, lab_dissections, lab_measures, lab_clusters, lab_trend_snapshots, lab_profiles, lab_ideas, lab_scripts, lab_script_versions, lab_outcomes, lab_priors, lab_runs, lab_spend, ...`). It fixed CINTEL gaps on purpose: follower snapshots, nullable saves (CINTEL writes `saves: 0`), breakout against the creator's own baseline, a spend gate with monthly caps (`LAB_APIFY_CAP_USD` 30, `LAB_STT_CAP_USD` 10, `LAB_DRY=1`).
- Providers: Apify direct (`APIFY_API_TOKEN`), OpenAI speech-to-text (`OPENAI_API_KEY`), the local `claude` CLI for dissection, ideas and scripts, optional YouTube Analytics and Instagram insights OAuth, Product Hunt, GitHub, HN and Reddit feeds (`v2/SETUP.md`).
- Status: built and merged on branches `ui-polish` and `lab-v2`; **dry-mode and fixture tested; live checks unfilled** (`LIVE-CHECKS.md` results columns empty); frames approved provisionally, not by Brody (`v2/BUILD-REPORT.md`). Six routes: `/lab`, `/lab/{radar,breakouts,playbook,studio,ledger}`.
- Consequence: the Content Lab that FounderOS wants to "run on the full CINTEL backend" (ARCHITECTURE §5 module 3) is a **different system** from the Content Lab GladOS built. The GladOS one is richer in measures and honest numbers; CINTEL is richer in multi-tenancy, billing and ingestion plumbing. The module list in ARCHITECTURE (`/lab/creatorverse`, `/lab/studio`) does not match the six GladOS routes. Needs a decision (see 2.11).

### 2.10 Calling CINTEL as a separate service: auth bridge and tenant mapping

CINTEL's trust model is "Supabase user JWT plus workspace membership". FounderOS Go has its own users. Three options:

| Option | How | Cost | Mark |
|---|---|---|---|
| **A. Internal service route (recommended)** | Add a Nest module `internal/v1/*` guarded by the existing `ServiceRoleGuard` and a new `X-Acting-Workspace` header. Go calls CINTEL with `X-Internal-Key` plus the mapped CINTEL workspace id, and the controllers skip the JWT and membership step. | Small patch to CINTEL; the guard and key already exist. Fork CINTEL into `services/content-lab/` as ARCHITECTURE §8 proposes. | INFERRED design on VERIFIED guard |
| B. Shadow Supabase users | Go creates one Supabase Auth user per FounderOS user, adds them to `workspace_members`, and mints or exchanges a Supabase JWT per call. | `getUser(token)` asks Supabase Auth, so a self-signed JWT will only pass if the user exists and GoTrue accepts the claims (session id handling varies by version; not verified). Two user systems to keep in sync. | INFERRED |
| C. Supabase third-party auth | Configure Supabase to trust FounderOS-issued JWTs. | Supabase feature, not in this repo; needs Go to run an OIDC-style issuer. | INFERRED, unverified |

Everything the React app reads today through PostgREST (41 frontend files) has **no backend read API**. Because FounderOS's rule is "React talks only to Go", Content Lab needs one of: (i) Go reads CINTEL's Postgres through a read-only role with a fixed set of queries, (ii) CINTEL grows `internal/v1` read endpoints, or (iii) FounderOS proxies PostgREST with a service key and adds `workspace_id` filters itself (weakest, because it bypasses RLS). Recommend (ii) for the Content Lab surface list and (i) only for reporting.

Workspace mapping (INFERRED design):
- `workspaces` in CINTEL has `id, name, slug UNIQUE, owner_id, settings JSONB`. Create one CINTEL workspace per FounderOS workspace with `slug = "fos-<workspace-id>"` and `settings = {"founderos_workspace_id": "<id>", "founderos_org_id": "<id>"}` (the JSONB is unused today). Keep the authoritative link in the Go registry (`content_lab_links(workspace_id, cintel_workspace_id)`). Keep it unique both ways.
- `owner_id` references `auth.users`, so a **service owner user** is needed per CINTEL project even with option A. Create one at provisioning.
- Members: option A needs none; roles stay in Go. Option B needs `workspace_members` rows.
- Billing and credits: CINTEL meters credits per workspace and gates AI calls. FounderOS ARCHITECTURE §3 makes Go the usage ledger. Either set every CINTEL workspace to an unlimited internal plan and meter in Go from job callbacks, or map CINTEL credits to FounderOS credits. Not decided; do not let two ledgers drift.
- Secrets: Gemini can be per workspace (`workspace_secrets.ai_gateway_key`); **Apify is one global token** (`APIFY_TOKEN` env), so Apify cost cannot be attributed per workspace without Go wrapping every job or CINTEL logging run cost per workspace. `pipeline_runs` and `usage_records` may hold some of it; not read.
- Jobs: CINTEL is async. Go needs `POST scrape` then poll or a webhook. CINTEL has **no outbound webhook or callback**. Add one, or poll `scrape_jobs` and `pipeline_runs`. Realtime (Supabase) is the existing push path.
- Streaming: `POST /chat/stream` is SSE; the Go proxy must pass it through unbuffered (the server sets `X-Accel-Buffering: no`).

### 2.11 Integration contract FounderOS 2.0 should spec (CINTEL)

- Decision first: **CINTEL as is, or the GladOS Lab as the Content Lab engine**, or CINTEL plus GladOS's measures. CINTEL cannot do breakout vs baseline, follower history, short-form transcription, scripts or voice (audit gaps 1 to 16). GladOS Lab does, but is Next.js and SQLite and "no code carries over" (ARCHITECTURE §1). Port the GladOS design into CINTEL tables or into Go and treat CINTEL as the ingestion layer only.
- Service shape: `services/content-lab/` fork of `backend/` plus a trimmed `supabase/migrations`, own Postgres (D4: separate). Go is the only caller; the CINTEL URL and `INTERNAL_API_KEY` are server secrets.
- Add `internal/v1` endpoints (auth via `ServiceRoleGuard`): create workspace, add creator or source, trigger scrape, list posts and analyses with filters and paging, list creators, trends, daily report, run-status, usage, delete workspace. Match the Go openapi.
- Fix or remove the nine dead frontend routes and wire analysis: a producer for the `analysis` queue after scrape, correct queue names, a `daily-report` trigger, a cron or event for the analyse step now that pg_cron is off.
- Meter: report Apify cost and Gemini tokens per workspace to Go on each job end.
- Transcription: add a speech-to-text provider (CINTEL has none for short-form), run it on a MIOSA worker or a hosted API.
- Honest status: a Content Lab tile reads Connected only if `GET /health/details` plus a live Apify and Gemini key check pass; otherwise Not configured with a Set up link.
- Health and version: Go calls `GET /api/v1/health`; show queue depth from pg-boss.
- Env contract for ops: `SUPABASE_*`, `DATABASE_URL`, `APIFY_TOKEN`, `GEMINI_API_KEY`, `INTERNAL_API_KEY`, `RSSHUB_URL`, `CORS_ORIGIN`, `BACKEND_URL`, `RAPIDAPI_KEY`.

### 2.12 Risks (CINTEL)

1. **Supabase lock-in.** Auth, RLS, RPCs, Realtime and edge functions all assume a Supabase project. "Postgres" in ARCHITECTURE §2 understates it; a plain Postgres swap is a rewrite of auth and RLS.
2. **No service auth on business routes.** The bridge needs CINTEL patches; this is a fork, not a dependency.
3. **Half-finished migration.** Unreachable workers, mismatched queue names, nine dead frontend routes, `.env.example` out of date, pg_cron unscheduled. Treat the backend as unproven; run live checks before specing screens on it.
4. **Wrong product match.** Several GladOS Content Lab capabilities (breakout vs baseline, follower history, scripts, voice) are in the audit's known gaps.
5. **Scraping legality and cost.** Apify actors for six platforms on one global token; per-run price not recorded in CINTEL (GladOS noted no cost data). Cost attribution per workspace is missing.
6. **Stale model attribution.** `analyzed_by` defaults to `gpt-4o`; no prompt versioning, so aggregates mix model generations.
7. **Service-role backend bypasses RLS.** Every controller needs a hand-written membership check; a missed check leaks across workspaces.
8. **Two credit systems** (CINTEL's and FounderOS's) will disagree.
9. **No transcription for TikTok and Reels**, the main short-form formats Brody makes.
10. **Shallow clone** here (1 commit); history, issues and PR state were not inspected.

---

## 3. MIOSA SDK (`@miosa/sdk`)

Repo `SDK/` = `miosa-typescript`, `package.json` name `@miosa/sdk` version **2.0.6**, MIT, ESM only (`exports` has only `import`, though the README says "ESM + CJS"; the README and package disagree). **GladOS depends on `^3.2.5`** (`GP/package.json:33`) and its connector notes "@miosa/sdk 3.2.5's computers.list() expects `data`, but the API answers `{ total, computers }` (checked 2026-10-07)" (`GP/lib/compute/miosa.ts:11`). So the SDK source read here is **older than what GladOS ran against**, and the clone's HEAD is a revert of a v2.0.7 release. Method names below are from 2.0.6; expect additions and some response-shape changes in 3.x. Pin the SDK major in the spec and re-verify against the published package. VERIFIED for the facts; the implication is INFERRED.

### 3.1 Client setup and auth

- `import { Miosa } from "@miosa/sdk"`; `new Miosa({ apiKey, baseUrl?, tenant?, timeout?, maxRetries? })` (`SDK/src/client.ts`).
- Base URL default **`https://api.miosa.ai/api/v1`**; timeout 30 s; max retries 3 on statuses 429, 500, 502, 503, 504 with exponential backoff plus `Retry-After` honoured (`SDK/src/http.ts`).
- Auth: `Authorization: Bearer <key>`. Keys start `msk_` (soft warning otherwise); the docs example uses `msk_live_...` and the JSDoc uses `msk_u_...`. Pass `apiKey` **or** `accessToken`, not both. Optional header `X-MIOSA-Tenant` from `tenant`. VERIFIED `http.ts:149-154`, `client.ts:262-285`.
- Errors (`SDK/src/errors.ts`): 401 and 403 auth errors, 404 not found, 429 `RATE_LIMITED`, **402** payment or credits error, plus network and timeout errors. Request ids are surfaced. GladOS sends `Idempotency-Key` on create and resume (`GP/lib/compute/miosa.ts:277-285`); the SDK exposes `idempotencyKey` on webhooks. VERIFIED.
- Namespaces on the client (VERIFIED `client.ts`): `computers, sandboxes, devices, openComputers, deployments, databases, storage, volumes, apiKeys, usage, credits, tenant, regions, settings, webhooks, connectors, runtimeEnv, completions, embeddings, models, runs, agentRuns, agents, secrets, network, audit, organizations, workspaceMembers, workspaceInvites, orgInvites, cronJobs, functions, healthChecks, analytics, auditLog, templates, sandboxTemplates, mcp, email, channels, appDocuments, forge, cloud, ...`. `completions` and `embeddings` are OpenAI-compatible, which makes MIOSA a candidate model gateway for D5.

### 3.2 Computer lifecycle (exact method names)

`miosa.computers` (`SDK/src/resources/computers.ts`):

| Call | HTTP | Notes |
|---|---|---|
| `create(params)` | `POST /computers` | body `{template_type: "miosa-desktop" (default), name, size (default "small"), visibility, metadata, agent_runtime_profile_id, skip_agent_runtime_profile}`. `xlarge` is normalized to `xl`. Returns a `Computer` in `provisioning`. |
| `list({page, per_page, status})` | `GET /computers` | SDK 2.0.6 expects `{data: []}`; GladOS saw `{total, computers}` on the live API and calls REST directly. |
| `get(id)` | `GET /computers/:id` | |
| `update(id, {name, visibility, metadata})` | `PATCH /computers/:id` | |
| `delete(id)` | `DELETE /computers/:id` | |
| `viewerPassword(id)`, `rotateViewerPassword(id)` | `GET /computers/:id/viewer-password`, `POST .../rotate` | raw external viewer link only |

`Computer` instance (`SDK/src/resources/computer.ts`): `start()` (`POST /computers/:id/start`), `stop()` (`.../stop`), `restart()` (`.../restart`), `destroy()` (`DELETE`), `reload()`, `resize(size)` (`POST .../resize`), `clone(opts)`, `move(opts)`, `metrics(window="1h")`, `status`, `slug`, `publicUrl`, `previewUrl(port, path)`, `toJSON()`.
Status values the server emits (`SDK/src/types.ts:26-41`): `provisioning` (about 30 to 50 s on small), `active`, `paused`, `stopped`, `error`, `destroyed`. Legacy: `creating, starting, running, stopping`. There is **no separate "pause" call on a computer** in 2.0.6, although `paused` is a status; pause and resume exist on sandboxes. VERIFIED.
List filter by status; list is paged.

### 3.3 Sizes, plans, cost and usage

- Sizes: `xs, small, medium, large, xl` (`ComputerSize`, `SandboxSize`). SDK sandbox shape contract (`SDK/src/resources/sandboxes.ts:32-38`): xs 1 vCPU / 2 GB / 10 GB disk; small 2 / 4 / 10; medium 4 / 8 / 20; large 8 / 16 / 40; xl 16 / 32 / 80. A comment in `README.md:347` calls 2 vCPU / 4 GB "the canonical fast desktop profile". The Computer size to resource mapping is not stated in 2.0.6; assume the same, UNVERIFIED. GladOS also lists `micro, tiny, quad` for sandboxes but records that MIOSA docs do not list them (`GP/lib/compute/controls.ts:14`, `GP/lib/glassjaw/editor-sizes.ts`).
- Catalog calls (`miosa.regions`): `listRegions()` (`GET /compute/regions`), `catalog()` (`/compute/catalog`), `listSizes()` (`/compute/sizes`), `pricing()` (`/compute/pricing`), `listTemplates()`, `getTemplate(id)`. **Return shapes are untyped** (`[key: string]: unknown`), so prices are not encoded in the SDK. Do not hardcode prices; read them live.
- Plan and limits: `miosa.tenant.current()` (`GET /tenant/plan`) returns `{id, name, limits, usage}` (untyped maps). Preview-domain and branding: `miosa.tenant.get/set/verify/delete`.
- Credits: `miosa.credits.balance()` (`GET /credits/balance` -> `{balance, expires_at}`), `transactions({page, per_page})`, `usage()` (`GET /credits/usage` -> `{period_start, period_end, compute_credits, ai_credits, total_credits}`). VERIFIED `types.ts:425-453`.
- Usage: `miosa.usage.current()` (`GET /usage/summary` -> `{period_start, period_end, total_credits, ...}`), `sessions({computer_id, limit, cursor})` (`GET /usage/sessions` -> `{id, computer_id, started_at, ended_at, credits_used}`), `report({period_start, period_end, ...})`. The README says usage reports exist "per workspace, per external tenant"; the typed params do not show that filter. UNVERIFIED.
- Sandbox cost: `sandbox.usage()` / `miosa.sandboxes.usage(id)`; GladOS reads `billing_rate_cents_per_hour` and `paused_rate_cents_per_hour` from `GET /sandboxes/:id/usage` and states MIOSA bills **one credit per cent** (99,310 credits read as $993.10 on 2026-10-25), `GP/lib/compute/controls.ts:6-8`. There is no equivalent per-computer rate field in the 2.0.6 types. Computer cost per hour has to come from `pricing()` or `usage.sessions()`. UNVERIFIED which.

### 3.4 Sandboxes versus computers

| | Sandbox | Computer |
|---|---|---|
| Purpose | Light code-execution VM; exec, files, previews, snapshots. README: "Lightweight code-execution VMs". | Full Linux **desktop** VM (KasmVNC plus Xfce) with desktop control for agents. |
| Create | `miosa.sandboxes.create(params)` (`POST /sandboxes`); `createAgentWorkspace({name, externalWorkspaceId})`; `getOrCreate`; `getByName` | `miosa.computers.create(params)` |
| Params | `templateId, image, size, cpuCount, memoryMb, diskSizeMb, timeoutSec (1 to 86,400), idleTimeoutSec, persistent, alwaysOn, snapshot retention` | `template_type` (`miosa-desktop` or `miosa-sandbox`), `size`, `visibility`, `metadata`, runtime profile |
| States | `provisioning, running, paused, destroyed, error` | `provisioning, active, paused, stopped, error, destroyed` |
| Lifecycle | `pause(id)`, `resume(id)`, `extend(id, timeoutSec)`, `fork`, `delete(id)`, snapshots (`createSnapshot`, `listSnapshots`, `restoreSnapshot`, `deleteSnapshot`) | `start`, `stop`, `restart`, `resize`, `clone`, `move`, `destroy`; `checkpoints` sub-resource |
| Time to live | Has a TTL; GladOS notes a 1 day maximum, 422 above | No TTL; `autoStop` sub-resource |
| Previews | `expose(port)` -> `https://<port>-<slug>.sandbox.miosa.ai` | `previewUrl(port, path)`, `publicUrl` |

A `Computer` can also be created with template `miosa-sandbox`, so the line is a template choice, not two systems. The Studio render worker most likely wants a sandbox or a computer with the sandbox template, GUI work (computer use) wants `miosa-desktop`. INFERRED.

### 3.5 Exec, files, desktop and VNC, logs, events

**Exec** (`computer.exec`, `SDK/src/resources/exec.ts`):
- `bash(command, timeout?)` -> `POST /computers/:id/exec`, returns `ExecResult` (exit code, stdout, stderr). `python(code, timeout?)` -> `POST /computers/:id/exec/python`.
- `stream({command, args?, tty?, rows?, cols?})` -> WebSocket `.../exec/stream`, subprotocol `miosa-exec-v1`, events `stdout`, `stderr`, `exit`, `error`, `close`; `sendStdin(bytes)`, `close()`. Auth: Bearer in the header (Node `ws`) or `bearer.<key>` as a subprotocol (browser). **A browser-held key is therefore possible but must not happen in FounderOS**; Go proxies the socket.
- Shortcuts on `Computer`: `bash`, `python`, `run(instruction, {runner: "claude-code"|"codex"...})` (Agent Runs API, `cwd` default `/workspace`), `prompt(prompt, opts)`.
- Sandbox: `sandbox.run(instruction, opts)`, `prompt`, plus `POST /sandboxes/:id/exec` (used by GladOS).

**Files** (`computer.files`): `upload`, `list(path)`, `download(path)` -> bytes, `export(path)`, `delete`, `stat`, `mkdir`, `rename`, `copy`, `chmod`, `readdir`, `readFile`, `writeFile`; `fs(workingDir)` gives a scoped helper. REST under `/computers/:id/files` (`.../write`, `.../mkdir`, `.../rename`, `.../copy`, `.../chmod`, `.../export`). Sandbox: `files.write/read/readText/tree/writeMany`, `writeFile`, `download`, `createExport`, `downloadExport`, `listFiles`, `statFile`. GladOS writes with `POST /sandboxes/:id/files/write {path, content_base64}`. VERIFIED.

**Desktop and VNC** (`computer.desktop`, `/computers/:id/desktop/*`): `screenshot()` (bytes), `click`, `leftClick`, `rightClick`, `middleClick`, `doubleClick`, `moveMouse`, `type`, `write`, `key`, `press`, `scroll`, `drag`, `wait`, `windows()`, `cursor()`, `focusWindow(id)`, `launch(app)`; also `screenshotRegion`. This is the computer-use API for agents.
Human viewing: `desktop_url` on `ComputerData` (KasmVNC URL, desktop templates); `computer.vncCredentials()` (`GET /computers/:id/vnc-credentials`), `streamToken()` (`POST .../stream-token`), `embed()` (`GET .../embed`), `urls()`, `apps()`. `viewerPassword` and `rotateViewerPassword` cover the raw `*.computer.miosa.ai/desktop/index.html` link. GladOS embeds through `computers.get(id).embed()` (`GP/app/api/compute/embed/route.ts`). Which of `embed`, `streamToken` or `desktop_url` is the right one for an Electron `<webview>` iframe is UNVERIFIED; needs a live test. VERIFIED methods, INFERRED usage.

**Logs and metrics**: `computer.logs.get(query)` (`GET /computers/:id/logs`), `computer.logs.stream()` (`GET .../logs/stream`, SSE, async iterator), `computer.metrics(window)`; sandbox `getLogs(lines)`, `metrics(window)`.

**Events**: `computer.events.subscribe({subscribe: ["file","process", ...], paths})` opens a WebSocket (`miosa-events-v1`) emitting e.g. `file.created`, `process.started`, `window.focus_changed`. Tenant-level event streams: `tenant-events.ts` (`SDK/src/resources/tenant-events.ts`), not read.

### 3.6 Webhooks and limits

- `miosa.webhooks` (`SDK/src/resources/webhooks.ts`): `list`, `get`, `create({url, events[], secret?, enabled?, idempotencyKey?})`, `update`, `delete`, `test(id)`, `deliveries(id)`. Record has `state`, `attempt_count`, `next_retry_at`, `response_status`, so deliveries retry. **The event name catalog is not in the SDK** (`events: string[]`). Signature verification scheme (header name, algorithm) is not in the SDK either. UNVERIFIED; needs MIOSA docs. Use webhooks for computer state changes and usage alerts instead of polling, once the names are known.
- Limits: HTTP 429 `RATE_LIMITED` with `Retry-After`; 402 on insufficient credits. Plan limits sit in `tenant.current().limits` (untyped). Sandbox TTL max 86,400 s (GladOS, from MIOSA docs). Idle auto-stop settings (`autoStop`, `idleTimeoutSec`). Concrete rate-limit and quota numbers were not found in this repo. UNVERIFIED.
- Other: `miosa.quotas` resource file exists (`SDK/src/resources/quotas.ts`), `governance.ts`, `network_policy.ts` (egress rules per computer), `egress*` (secret vault and host allowlist), `connectors` (provider credentials materialized into a sandbox without the app seeing the key), `openComputers` (register your own machine, "BYOC"). The last one is the likely route for ARCHITECTURE module 2's "or your own Mac". INFERRED.

### 3.7 GladOS connector (`GP/lib/compute/`)

Files: `miosa.ts` (404 lines), `controls.ts` (107), `GP/lib/glassjaw/editor-{provision,boot,sizes}.ts`, `editors.ts`, `team-publish.ts`, routes `GP/app/api/compute/{embed,computers/[id],sandboxes,sandboxes/[id]}/route.ts` and `GP/app/api/glassjaw/editors/*`. UI `GP/app/compute/page.tsx`.

Calls it uses (VERIFIED):
- Key: `MIOSA_API_KEY` through `resolveCred`; base `MIOSA_BASE_URL` default `https://api.miosa.ai/api/v1`.
- **Raw REST** (not the SDK) for: `GET /sandboxes?limit=50`, `GET /sandboxes/:id/usage`, `GET /computers`, `POST /sandboxes` (body `{template_id, size, timeout_sec, name}` with `Idempotency-Key`), `POST /sandboxes/:id/{pause,resume,stop}`, `POST /sandboxes/:id/extend {timeout_sec}`, `DELETE /sandboxes/:id`, `PATCH /sandboxes/:id/resources {cpu_count, memory_mb, restart?}` (resize; MIOSA may recreate the sandbox from its disk with a new id), `GET /sandboxes/:id`, `POST /sandboxes/:id/exec`, `POST /sandboxes/:id/files/write {path, content_base64}`, `POST /computers/:id/{start,stop,restart}`.
- **SDK** for: `new Miosa({apiKey, baseUrl}).computers.get(id)` plus `.embed()`, and `.credits.balance()`.
- Not used: computer **create** and **delete** (GladOS never creates computers, only sandboxes; the Studio editor is a sandbox), desktop control, webhooks, `usage.*`, `regions.pricing()`.
- Rules in `controls.ts` worth keeping: confirm before any billing action (`create, resume, extend, start, restart`), confirm before destroy, never guess a rate (show "rate not given" when MIOSA gives none), cents per hour equals credits per hour.
- Why raw REST: the SDK's `computers.list()` shape did not match the API (`{total, computers}` vs `{data}`) on 2026-10-07; sandbox paths were "read from the SDK and CLI, 2026-10-25".

### 3.8 Integration contract FounderOS 2.0 should spec (MIOSA)

- Go owns the MIOSA key (`MIOSA_API_KEY`, server only). One MIOSA tenant for the whole FounderOS install, or per customer if MIOSA allows (tenant header, `externalWorkspaceId`; the white-label example and `connectors` use `externalWorkspaceId` to scope credentials per customer workspace, so the mapping field exists). Go registry table: `computers(id, workspace_id, miosa_id, kind sandbox|computer, size, template, status, assigned_to agent|studio|person, created_by, cost_cents_per_hour, ...)`.
- Registry operations (Go): `create`, `start`, `stop`, `restart`, `pause`, `resume`, `resize`, `delete`, `list`, `get`, with the confirm-before-billing rule and an `Idempotency-Key` on create. State machine in Go maps MIOSA statuses (`provisioning, active/running, paused, stopped, error, destroyed`) to FounderOS "making, running, asleep, stopped, error, gone".
- Cost: poll `credits.balance()`, `credits.usage()`, `usage.sessions({computer_id})` and `sandbox usage` on an interval into the Usage ledger; attribute by `computer_id` to agent, module and person. Prefer webhooks once event names are known. Show "rate not available" when MIOSA gives none.
- Exec and files: Go proxies `exec` (REST and WebSocket `miosa-exec-v1`) and `files` for Studio render jobs; render workers receive inputs by `files.upload`, run `exec`, return outputs by `files.export` or `download`. Use sandboxes for headless render, computers for GUI and computer use.
- Desktop viewer: Go mints the viewer link or stream token server side (`embed()` or `streamToken()`) and gives the Electron webview a short-lived URL. Never ship `msk_` to the renderer.
- Agent runs: `computer.run(instruction, {runner})` and `sandbox.run` are available (Agent Runs API); decision D3 (where agents run) should evaluate it against BusinessOS's runtime.
- BYOC: `openComputers` for "your own Mac"; verify the registration flow live.
- Connections module: the MIOSA tile reads Connected only after `credits.balance()` succeeds, else Not configured with Set up. Log request ids.
- Pin `@miosa/sdk` at the exact version FounderOS tests against (3.x per GladOS), and wrap it in one Go or TS adapter so shape changes (like the `list()` mismatch) stay in one place. Because the SDK is TypeScript, either call MIOSA from a small Node sidecar, or write a Go client from MIOSA's OpenAPI (not found in this repo). UNVERIFIED whether an OpenAPI exists.

### 3.9 Risks (MIOSA)

1. **SDK-API drift.** The SDK read here (2.0.6) is older than GladOS's (3.2.5), and GladOS already bypasses it for lists because of shape mismatch. Responses are loosely typed (`[key: string]: unknown`).
2. **TypeScript-only SDK.** Go backend must either run a Node adapter or re-implement REST.
3. **No price data in the SDK.** Sizes and per-hour rates come from live calls; computer rates are not typed. Cost display must be honest-or-absent.
4. **Billing exposure.** Running computers bill by the hour; sandboxes have TTLs, computers rely on auto-stop. A leaked or runaway job is a real cost; needs budgets and caps (Usage module) enforced in Go before create and start.
5. **Undocumented here:** webhook event names and signature scheme, rate-limit numbers, plan limits, the Computer size to resource mapping, `usage` per external tenant filter, OpenAPI spec.
6. **Key scope.** `msk_` keys are tenant-wide; no per-workspace key was seen. One FounderOS bug can touch every customer's machines if tenants are not separated at MIOSA.
7. **Resize can recreate** a sandbox with a new id (GladOS handles `restarted: true`); the registry must follow ids.
8. **Preview URLs are public by default** (`visibility: "public"`); FounderOS must create with `tenant` or `key` visibility unless a page is meant to be public.
9. **Vendor concentration.** MIOSA is also OE's managed host, the model gateway candidate and compute. One outage or pricing change hits three modules.

---

## Cross-service notes for the spec

- Ownership rule holds: OE keeps knowledge, CINTEL keeps its own Postgres, MIOSA holds machines, Go holds the registry, ledger and graph joins. All three need a **workspace id mapping table** in Go: `oe_workspace_id`, `cintel_workspace_id`, `miosa` tenant or `externalWorkspaceId`.
- Each service has a different auth: OE Bearer key (`oe_...`), CINTEL Supabase JWT (needs a bridge), MIOSA Bearer `msk_...`. Go stores three secrets per install, never in the renderer.
- Each service has its own honest health: OE `GET /api/health`, CINTEL `GET /api/v1/health`, MIOSA `credits.balance()`. The Connections module and Home owner view read from those.
- Streaming appears in all three (OE `/api/rag/stream` SSE, CINTEL `/chat/stream` SSE, MIOSA exec WebSocket and logs SSE). The Go API needs one streaming pattern (SSE passthrough with no buffering, WebSocket relay) in the openapi contract; a plain generated REST client will not cover these.
- Open items that need a live check before specing screens: OE search latency and Ollama dependence; CINTEL analyse trigger after the pg_cron removal; MIOSA computer viewer embed method, webhook events and per-computer rates.
