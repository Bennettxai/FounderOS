# M08 Skills tree

Version 1, 2026-11-22. Phase P5. Library wave W5 (plus W2 to W4 items already installed). Depends on M05 (agents, the tool registry and runtime), M07 (the graph package, the OE client and the Knowledge view), storage (SPEC §6.14).

---

## 1. Purpose and done

The skills registry for a workspace: every skill is a `SKILL.md` (plus optional files and a `GROUP` file) stored per workspace, versioned by content hash, indexed in OE, and linked many-to-many to agents. The module draws agents and their skills on the shared graph engine, gives each skill a page, builds new skills with propose-then-create, and imports a folder of `SKILL.md` files.

**Done means:**
- Skills are registry rows with `slug`, `name`, `description`, `Domain/Group`, `version sha` and body; their files sit in storage under the workspace; `SKILL.md` is indexed in OE.
- An agent's prompt lists only its linked skills; `skills_load` returns the body and counts a run.
- `GET /graph?view=skills` draws agents and skills with depth by dependency, and M08 adds the skill ring to `view=knowledge`.
- Propose writes nothing; create is the one write, with kebab, placement and collision checks.
- Import of a folder runs a dry run report first, then commits idempotently.

## 2. Sources

| Source | What we take | What we leave |
|---|---|---|
| GladOS `/skills` (research/03 §7; `lib/skills-catalog.ts` read 2026-11-22) | `SKILL.md` with YAML frontmatter (`name`, `description`; inline, quoted or block scalars); one-line `GROUP` file `Domain/Group`; hierarchy core, domain, group, skill; `toKebabCase` (NFKD, strip accents, lowercase, non-alphanumerics to `-`, trim, cut at 60); `deriveSkillName` (first 5 non-stopword words, kebab, cut at 40, fallback `draft-skill`); `proposePlacement` (token overlap with each `Domain/Group` corpus, tokens over 2 chars, stopwords removed, ties alphabetical, up to 3, empty catalogue gives `General/Uncategorised`); `createDraftSkill` (kebab regex, description and placement required, path must stay inside the skills root, a collision refuses, description JSON-quoted, a "Draft" line); search dims non-matches | the `~/.claude/skills` disk store, the `skills` table fallback with a single `ownerAgentId`, the slug-prefix group heuristic, `live|learning|planned` statuses |
| Bennett-OS (research/04 §3, "take" 6) | Skills tree as a filtered view of the same canvas; "breaks into / builds on" as the dependency model | `SkillsGrid` dummy bodies |
| BusinessOS (research/01 §5.1) | nothing | `BE/skills/` loader and `/api/skills` (3 install-level skills), Sorx |
| OE (research/05 §1.3, §1.8) | `POST /api/ingest` for indexing; `stats.skills` per workspace as an informational count | everything else |
| Claude skill format | `name` ≤ 64 chars, `description` ≤ 1,024 chars | |

## 3. Screens

Routes: `/skills` (Tree, default), `/skills?view=list`, `/skills/:slug`, `/skills/new`, `/skills/import`. View switch with `toggle-group` (W2). States on every view: `loading` (`skeleton`), `empty` (`empty`), `error` (`error-line`), `not_configured`, `ready`. OE `none` never blocks skills: each skill shows "Not indexed: brain not set up" with a Set up link to `/connections#optimal-engine`.

### 3.1 Skills tree (`/skills`)

Same engine, renderer, camera, physics, chrome and grounds as the Knowledge tree (M07 §3.2); only the layout function and the node set differ.

| Region | Contents | Library items |
|---|---|---|
| Canvas | `view=skills` graph (module code) | none (D2) |
| Filter row | department chips, lens select (Skill group, Status, Unused), search (dims non-matches), fullscreen | `chip` (W3), `select` (W2), `input-group` (W2), `button` (W1) |
| Header stats | skills in the registry, linked, unused, runs 30d, "Brain sees {n} skills" (OE `stats.skills`, absent when unknown) | `stat` (W3) |
| Directory | groups Agents, Skills; click jumps; hover pre-lights | `scroll-area` (W2), `item` (W2) |
| Skill card (left column) | name, `Domain / Group`, description, status, version (12 chars), used by, builds on, runs 30d, Open skill page | `card` (W1), `badge` (W2), `item` (W2), `sparkline` (W5) |
| Agent card | name, department, linked skills with pinned versions; Open agent (M05 sheet) | `card` (W1), `item` (W2) |
| Screen-reader table | every drawn node | `table` (W2) |

**Layout (`web/src/graph/layout/skills.ts`, pure):**

| Rule | Value |
|---|---|
| Rings | M07's `RING_FRAC` (0 / 105 / 152 / 200 / 248 per 600 of min(W, H)) |
| Ring 0 | core (the workspace) |
| Ring 1 | agents, in department sectors (density weighted by agents plus skills, `SECTOR_FILL 0.84`, first sector at −π/2, order by `fos_departments.position`); agents with no department in a Support sector; skills linked to no agent in an Unassigned sector |
| Skill depth | 0 when an agent in the sector links it directly; else 1 + the smallest depth of a skill in the sector that builds on it |
| Skill ring | `2 + min(depth, 2)`; depth over 2 sits on ring 4 with a depth badge on its card |
| Dedupe | one node per skill per sector (`skill:<slug>@<sector>`), at the mean angle of its owners, clamped to the sector |
| No tool ring | tools are not drawn in this view |
| Focused department | M07's tree bands: core 0.86, department 0.76, agents 0.50, depth-0 skills 0.28, deeper skills 0.09; `MIN_BAND_GAP 48`; branches ≤ 45° |
| Edges | `pillar` core to department; `member_of` agent to department; `uses_skill` agent to skill; skill to skill `uses` with `data.rel = "builds_on"` |
| Status ink | `live` full; `draft` 0.7 with a dashed ring; archived skills are not drawn |

Interactions are M07 §3.2.10 with these cards; Esc layering, stepping, drag, zoom and fullscreen are identical.

### 3.2 Library list (`/skills?view=list`)

| Region | Contents | Library items |
|---|---|---|
| Toolbar | search, group facet, status facet, "Unused only", New skill, Import | `input-group` (W2), `chip` (W3), `switch` (W2), `button` (W1) |
| Table | name, `Domain / Group`, status, version, agents, runs 30d, last run, indexed state | `data-table` (W4), `badge` (W2) |
| Row click | opens `/skills/:slug` | |

### 3.3 Skill page (`/skills/:slug`)

| Region | Contents | Library items |
|---|---|---|
| Header | breadcrumb `Domain / Group / name`; status; version sha (12 chars, copy); actions: Edit, Link to agent, Reindex, Archive | `breadcrumb` (W2), `badge` (W2), `dropdown-menu` (W2), `button` (W1) |
| What it does | description; rendered body; raw toggle | `typography` (W2), `code-block` (W3), `toggle-group` (W2) |
| Edit | the full `SKILL.md` text; Save makes a new version (stale save refused) | `textarea` (W2), `field` (W2), `alert` (W2), `toast` (W2) |
| Files | file tree of the current version; preview of the selected text file | `file-tree` (W5), `code-block` (W3) |
| Used by | agents with pinned sha or "latest"; unlink; link with an agent picker | `item` (W2), `combobox` (W4), `avatar` (W2) |
| Builds on / Used in | dependency lists; add with a skill picker; a cycle shows the refusal | `item` (W2), `combobox` (W4), `error-line` (W2) |
| Runs | 7 d, 30 d, all time; 30-day sparkline; last 20 runs (agent, time, ok) linking to the M05 run feed | `stat` (W3), `sparkline` (W5), `item` (W2) |
| Versions | sha, when, by, files; open a version's body | `table` (W2), `sheet` (W2), `code-block` (W3) |
| Brain | OE index state (`indexed` with sha and time, `pending`, `failed` with the real error, `not_configured`); Reindex | `badge` (W2), `button` (W1) |

States: `draft` (banner "Draft: flesh it out before agents rely on it"), `archived` (read only, Restore for admin), stale save (409 message "Someone saved a newer version; reload to see it"), version diff (waits on library item `diff`, W6; logged per SPEC §0, the versions list still works).

### 3.4 Builder (`/skills/new`)

| Step | Contents | Library items |
|---|---|---|
| 1 Describe | "Describe the new skill": 20 to 1,024 chars; Propose | `textarea` (W2), `field` (W2), `button` (W1) |
| 2 Place and name | proposed `Domain / Group` plus up to 2 alternates, or Other (Domain and Group inputs); name prefilled from the description, kebab preview live; collision warning with the suggested `-2` name | `radio-group` (W2), `input` (W2), `alert` (W2) |
| 3 Create | Create (manager); on success a toast and the skill page in draft | `button` (W1), `toast` (W2) |

States: propose busy (`spinner`), propose returned only `General / Uncategorised` (empty catalogue), member without create rights (Create disabled with the reason).

### 3.5 Import (`/skills/import`)

| Step | Contents | Library items |
|---|---|---|
| 1 Choose a folder | directory picker (`webkitdirectory`, works in Electron's Chromium); shows file count and size; limits stated | `attachment` (W3), `button` (W1) |
| 2 Dry run report | per skill: slug, name, group, result (`new`, `update`, `unchanged`, `invalid` with reason, `skipped`), files, size, warnings; switch "Update skills that changed"; per-row skip | `data-table` (W4), `badge` (W2), `switch` (W2), `checkbox` (W2) |
| 3 Commit | progress, then counts (created, updated, unchanged, skipped, failed) | `progress` (W3), `stat` (W3) |

States: upload over limits (refused before upload where the browser can measure), report expired after 1 h ("Run the import again"), nothing to import (no `SKILL.md` found).

### 3.6 In other modules
- M05 agent sheet, What it does: linked skills as `chip` (W3) with pinned version; Link opens a `combobox` (W4) of skills; Unlink. Manager only.
- M07 Knowledge tree: the skill ring and skill cards (§6.6).

### 3.7 Screen context sent to the chat dock (SPEC §7.5)

| Screen | `selected_ids` | Summary (≤ 4,000 chars) | Quick actions |
|---|---|---|---|
| Tree, List | selected skill or agent | counts (total, linked, unused, drafts), the selected item's fields | "Which skills are unused?", "Which agents share {skill}?" |
| Skill page | the skill id | name, group, description, version, used by, runs 30d, first 2,000 chars of the body | "Improve this skill", "Which agent should use this?" |
| Builder | none | the description typed so far | "Draft the body for this skill" |

## 4. Data

Migrations `198` and `199`, all with `workspace_id`, forced RLS, the §6.2 policy and `workspace_id`-led indexes.

| Migration | Table | Columns and constraints |
|---|---|---|
| 198 `fos_skills_registry` | `fos_skills` | `id uuid pk`, `slug text` (kebab `^[a-z0-9]+(-[a-z0-9]+)*$`, ≤ 60, unique `(workspace_id, slug)`, immutable), `name text` (≤ 64), `description text not null` (≤ 1,024), `domain text` (≤ 60, no `/`), `group_name text` (≤ 60, no `/`), `status text` check `draft|live|archived` default `draft`, `current_sha char(64)`, `source text` check `builder|import|api`, `oe_state text` check `pending|indexed|failed|not_configured`, `oe_signal_id text null`, `oe_indexed_sha char(64) null`, `oe_error text null`, `created_by text`, `created_at`, `updated_at` |
| 198 | `fos_skill_versions` | `id`, `skill_id` → cascade, `sha char(64)`, `body text` (the full `SKILL.md`, ≤ 200 KB), `frontmatter jsonb`, `files jsonb` (`[{path, size, sha256, storage_key}]`), `created_by`, `created_at`; unique `(skill_id, sha)` |
| 199 `fos_skills_links` | `fos_agent_skills` | `agent_id` → `fos_agents` cascade, `skill_id` → `fos_skills` cascade, `pinned_sha char(64) null` (null = current), `added_by`, `added_at`; pk `(agent_id, skill_id)` |
| 199 | `fos_skill_deps` | `skill_id` → cascade, `builds_on_id` → `fos_skills` cascade, `source text` check `frontmatter|manual`; pk `(skill_id, builds_on_id)`; check `skill_id <> builds_on_id`; cycles refused in the service |
| 199 | `fos_skill_runs` | `id`, `skill_id`, `version_sha`, `agent_id`, `run_id` → `fos_agent_runs` cascade, `read_nodes text[]` (OE folders the run read, §6.6), `at`; unique `(run_id, skill_id)`; index `(workspace_id, skill_id, at desc)` |
| 199 | `fos_skill_imports` | `id`, `created_by`, `storage_prefix`, `report jsonb`, `status` check `dry_run|committed|expired`, `result jsonb null`, `expires_at`, `created_at` |

**Files.** Storage keys `<ws>/skills/<skill_id>/<sha>/<path>`; a file shared by two versions is stored once per version (simple, small). `GROUP` is stored as a file and mirrored into `domain`, `group_name`.

**Version sha.** SHA-256 over the skill's files sorted by path, each contributing `path`, a NUL byte, the hex SHA-256 of its content, and a newline. The UI shows the first 12 hex chars.

## 5. API

All under `/api/v1/fos`, behind `RequireWorkspace`. Errors per SPEC §6.3. Every POST accepts `Idempotency-Key`.

### 5.1 Roles

| Action | member | manager | admin | owner |
|---|---|---|---|---|
| Read skills, files, versions, runs, graph; propose | yes | yes | yes | yes |
| Create, edit body, change placement, link to agents, dependencies, import, reindex | | yes | yes | yes |
| Archive and restore | | | yes | yes |

### 5.2 Routes

| Route | Body or query | Response | Role, class | Errors |
|---|---|---|---|---|
| `GET /skills` | `?q=&group=&status=&agent_id=&unused=&limit=&cursor=` | `{items: SkillSummary[], next_cursor}` | member, read | |
| `GET /skills/groups` | | `{items: [{domain, group, count}]}` | member, read | |
| `GET /skills/:slug` | | `Skill` | member, read | 404 |
| `GET /skills/:slug/files` | `?sha=` | `{files: [{path, size, sha256}]}` | member, read | |
| `GET /skills/:slug/files/content` | `?path=&sha=` | `{path, content}` for text ≤ 1 MB, else `{signed_url}` | member, read | 404 |
| `GET /skills/:slug/versions` | | `{items: [{sha, created_at, created_by, files}]}` | member, read | |
| `GET /skills/:slug/versions/:sha` | | `{sha, body, frontmatter, files}` | member, read | 404 |
| `GET /skills/:slug/runs` | `?cursor=` | `{items: [{run_id, agent, at, ok}], stats: {d7, d30, total, last_at}}` | member, read | |
| `POST /skills/propose` | `{description}` | `{proposed: Placement, alternates: Placement[≤ 2], name, collision, suggestion?}` | member, read | 400 |
| `POST /skills` | `{name, description, domain, group}` | 201 `Skill` | manager, write | 400 `invalid_name`, 400 `description_required`, 400 `placement_required`, 409 `skill_exists` |
| `PATCH /skills/:slug` | `{description?, domain?, group?, status?}` | `Skill` (a new version when frontmatter or `GROUP` changes) | manager (archive: admin), write | 400, 409 |
| `PUT /skills/:slug/body` | `{body, files?: [{path, content_base64}]}`, header `If-Match: <sha>` | `Skill` | manager, write | 400 `invalid_frontmatter`, 409 `stale_version`, 413 |
| `POST /skills/:slug/agents` | `{agent_id, pinned_sha?}` | 201 | manager, write | 404, 409 duplicate |
| `DELETE /skills/:slug/agents/:agent_id` | | 204 | manager, write | |
| `POST /skills/:slug/deps` | `{builds_on}` | 201 | manager, write | 409 `dependency_cycle` (names the cycle) |
| `DELETE /skills/:slug/deps/:builds_on` | | 204 | manager, write | |
| `POST /skills/:slug/reindex` | | 202 | manager, write | 503 `not_configured` |
| `POST /skills/import` | multipart: files with relative paths | 201 `{import_id, report, expires_at}` | manager, write | 413, 400 |
| `POST /skills/import/:id/commit` | `{update_changed, skip: [slug]}` | `{created, updated, unchanged, skipped, failed: [{slug, reason}]}` | manager, write | 410 `import_expired` |

- `SkillSummary`: `{slug, name, description, domain, group, status, version: sha12, agents_count, runs_30d, last_run_at, oe_state}`.
- `Skill`: summary plus `{current_sha, body, frontmatter, files, used_by: [{agent_id, name, pinned_sha}], builds_on: [slug], used_in: [slug], oe: {state, indexed_sha, signal_id, error}}`.
- `Placement`: `{domain, group, path: "Domain/Group/name"}`.
- Changes publish on the §6.5 `skills` topic (links also on `agents`), invalidating `['graph', *]`.

## 6. Jobs, integrations, env, metering and spend

### 6.1 `SKILL.md` parsing (`skills/parse.go`, pure)
- Frontmatter is the YAML between a first line `---` and the next `---`, parsed with `gopkg.in/yaml.v3` (inline, quoted and block scalars). Required: `name`, `description`. Optional: `builds_on: [slug]`, `reads: [oe-node-slug]`, `group: Domain/Group`. Unknown keys are kept in `frontmatter`.
- Placement: `GROUP` file (first line, trimmed), else frontmatter `group`, else `General/Uncategorised`. A value without exactly one `/` is invalid.
- Generated drafts write `description` JSON-quoted (valid YAML double-quoted), as GladOS does, so `: `, ` #` and leading quotes can't break it.

### 6.2 Propose and create
- **Propose** reads the catalogue (current versions) and returns placements and a name using the ported `proposePlacement` and `deriveSkillName`. It writes nothing: no rows, no storage, no OE call, no activity.
- **Create** is the one write, in one transaction: kebab check after `toKebabCase`; description and placement required; slug unique in the workspace (409 `a skill named "<slug>" already exists`); the storage key must resolve under `<ws>/skills/`. It writes `fos_skills`, `fos_skill_versions`, the draft `SKILL.md` (frontmatter `name`, `description`; body = the description, a blank line, "Draft: flesh this out before first use.") and the `GROUP` file, then enqueues indexing.

### 6.3 Versions
`PUT /skills/:slug/body` and frontmatter-changing `PATCH` parse the new `SKILL.md`, compute the sha, and insert a version only when the sha differs; `If-Match` must equal `current_sha`. `name` in the frontmatter must kebab to the slug (else 400). Frontmatter `builds_on` replaces the skill's `frontmatter` dependencies; `manual` ones are kept.

### 6.4 OE indexing (job `fos-skill-index`)
- On create and each new version: `POST /api/ingest {text: <SKILL.md>, title: "Skill: <name>", source_id: "fos-skill:<slug>@<sha12>", workspace}`. Only `SKILL.md` is ingested.
- Success stores `oe_signal_id`, `oe_indexed_sha`, `oe_state=indexed`. Failure stores the real error and retries after 1, 5 and 30 min, then stays `failed`. OE `none` sets `not_configured`.
- Older versions stay in OE (no delete in this run); a brain hit whose `source_id` sha isn't current is labelled "Older version" in M07 search results.

### 6.5 Runtime integration (with M05)
- The M05 prompt's skills index lists the agent's linked, non-archived skills as `- <slug>: <description>` (drafts marked "(draft)"), most-run first, cap 50 skills and 8,000 chars.
- `skills_load {slug}` returns the pinned or current body (≤ 40,000 chars) and writes `fos_skill_runs` once per `(run, skill)`. A skill not linked to the calling agent returns an error row ("{slug} isn't linked to this agent").
- `skills_read_file {slug, path}` returns a text file of that version (≤ 100 KB).
- Run counts come from `fos_skill_runs`; success joins `fos_agent_runs.ok`.

### 6.6 Graph contributions
- **`view=skills`**: M08 registers the builder (§3.1 layout data): `core`, `department`, `agent`, `skill` nodes; `pillar`, `member_of`, `uses_skill`, `uses` (builds on) edges.
- **`view=knowledge`** (contributor, M07 §6.3): `skill:<slug>@<dept>` on ring 3 for each skill linked to an agent in that department; `uses_skill` edges; `reads` edges skill to `knowledge_folder` from frontmatter `reads` (unknown slugs are listed as warnings on the skill page) and from observed reads: the OE folders of citations returned by `brain_search` and `brain_read` in runs that loaded the skill, stored in `fos_skill_runs.read_nodes`, top 5 folders per skill over 30 days.

### 6.7 Import
- A skill is a directory holding `SKILL.md`; its files are everything under it except subdirectories that hold their own `SKILL.md` (those are separate skills). Slug = `toKebabCase(directory name)`; a frontmatter `name` that differs is a warning.
- Ignored: `.git/`, `node_modules/`, `.DS_Store`. Refused paths: absolute, `..`, NUL, over 255 chars.
- Limits: ≤ 500 skills, ≤ 100 files per skill, ≤ 1 MB per file, ≤ 25 MB total.
- Dry run: parse all, resolve `builds_on` across the set and the registry (unknown slugs are warnings; an edge closing a cycle is dropped with a warning), compare shas: `new`, `update` (sha differs), `unchanged`. The upload is kept under `<ws>/skills/imports/<id>/` for 1 h.
- Commit: creates `new` skills, adds versions for `update` only when `update_changed` is true, skips the rest; one transaction per skill so one failure doesn't stop the others; a second commit of the same import returns the stored result.

### 6.8 Env, metering, spend
- Env: none new.
- No model calls in this module (propose is deterministic). OE ingest calls write `kind=oe` usage rows with `cost_cents` null. Loading a skill costs tokens inside the M05 run, metered there.
- Fakes: the `oe` fake covers indexing (`ok`, `error`, `not_configured`); the `llm` stub drives `skills_load` in runtime tests.

## 7. Agent tools

| Name | Class | Args |
|---|---|---|
| `skills_list` | read | `{q?, group?}` |
| `skills_load` | read | `{slug}` |
| `skills_read_file` | read | `{slug, path}` |
| `skills_propose` | read | `{description}` |
| `skills_create` | write | `{name, description, domain, group}` |
| `skills_update_body` | write | `{slug, body, if_sha}` |
| `skills_link_agent` | write | `{slug, agent}` |

`skills_load` and `skills_read_file` are granted to every agent by default (M05 grants every `read` tool).

## 8. Build items

| Id | Item | Done when | Live keys / fakes |
|---|---|---|---|
| M08-B01 | Migrations 198, 199 with RLS | `go test ./internal/founderos/skills -run TestM08Migrations`; tenancy suite | fakes |
| M08-B02 | Parser, placement rules, version sha, ported `toKebabCase`, `deriveSkillName`, `proposePlacement` | `TestParseFrontmatterScalars` (inline, quoted, block), `TestGroupFileWins`, `TestShaStableAcrossFileOrder`, `TestKebabCases`, `TestDeriveNameFallback`, `TestPlacementTiesAlphabetical`, `TestEmptyCatalogGeneral` | none |
| M08-B03 | Registry service: create (one write), patch, versions with `If-Match`, archive, file storage with path checks | `TestCreateIsOneWrite`, `TestCreateCollision409`, `TestStaleVersion409`, `TestSameShaNoNewVersion`, `TestStorageKeyStaysInside`, `TestDescriptionJSONQuoted` | fakes |
| M08-B04 | Propose (read only) | `TestProposeWritesNothing` (row counts, storage listing and OE fake calls unchanged), `TestProposeCollisionSuggestion` | fakes |
| M08-B05 | Links, dependencies with cycle refusal | `TestLinkManyToMany`, `TestPinnedShaServed`, `TestDependencyCycle409`, `TestFrontmatterDepsReplaceManualKept` | fakes |
| M08-B06 | Runtime integration (§6.5) | `TestPromptListsLinkedSkillsOnly`, `TestSkillsIndexCap`, `TestSkillLoadCountsOncePerRun`, `TestUnlinkedSkillLoadRefused` (M05 stub runs) | live: `ANTHROPIC_API_KEY` (an agent loads one linked skill) |
| M08-B07 | OE indexing job | `TestIndexOnCreate`, `TestIndexRetries`, `TestIndexNotConfigured` | local OE |
| M08-B08 | Import (§6.7) | `TestImportDryRunReport` (fixture folder with new, update, unchanged, invalid, nested, cycle), `TestImportLimits`, `TestImportCommitIdempotent`, `TestImportUpdateOnlyWhenAsked`, `TestImportExpired410` | fakes |
| M08-B09 | `view=skills` builder and the `view=knowledge` contributor (declared `reads`) | `TestSkillsViewShape`, `TestSkillDepthByDependency`, `TestSkillDedupePerSector`, `TestKnowledgeViewHasSkillRing`, validation passes | local OE |
| M08-B10 | Observed reads aggregation | `TestObservedReadsTop5Over30Days` | fakes |
| M08-B11 | M08 agent tools (§7) | registry contract; `TestSkillsCreateToolNeedsApproval` | fakes |
| M08-A01 | openapi for `/skills/**` with `x-action-class` | contract check green; `TestM08Shapes` | fakes |
| M08-A02 | Role matrix §5.1 | `TestM08RoleMatrix` | fakes |
| M08-U01 | Layout module `skills.ts` | vitest `skills-layout.test.ts`: determinism, sector rule, depth rings, dedupe at the owners' mean angle, Unassigned sector, focus bands | none |
| M08-U02 | Skills tree view and chrome | Playwright `skills-tree.spec.ts`: hover chain, skill card, search dims, lens Unused, department focus and Esc; the M07 perf spec run on `skills-200.json` (40 agents, 160 skills) meets M07 §9.2 | fakes |
| M08-U03 | Library list | Playwright `skills-list.spec.ts` (facets, unused filter, row opens page) | fakes |
| M08-U04 | Skill page | Playwright `skill-page.spec.ts`: edit saves a new version; a stale save shows the 409 message; link and unlink an agent; a cycle shows the refusal | fakes |
| M08-U05 | Builder | Playwright `skill-builder.spec.ts`: propose shows 1 plus up to 2 placements; collision suggests `-2`; create lands on the draft page | fakes |
| M08-U06 | Import | Playwright `skill-import.spec.ts` with the fixture folder: report rows match, commit counts match | fakes |
| M08-U07 | M05 sheet skills section and M07 skill cards | Playwright: link from the agent sheet shows on the Skills tree after the `skills` event | fakes |

## 9. Tests

- **Go:** every test in §8, tenancy suite, contract check.
- **Web:** vitest for the layout module and the import report table; Playwright specs in §8.
- **Honesty:** with OE `none`, every skill shows "Not indexed" plus a Set up link and the header's "Brain sees" stat is absent; with no skills, the tree, list and agent sheet show the empty state with New skill and Import.
- **Smoke:** `/skills`, `/skills?view=list`, `/skills/new`, `/skills/import` render on a fresh install.

## 10. Out of scope

- Running skills outside an agent run (skills only load inside M05 turns; Studio sandboxes are M02's).
- Syncing with `~/.claude/skills` or any disk directory; exporting skills back to a folder.
- Deleting skills or their OE contexts (archive only).
- Version diffs until the library's `diff` (W6) exists.
- A marketplace or sharing skills across workspaces.

## 11. Open questions, with the defaults taken

| # | Question | Default |
|---|---|---|
| 1 | Can agents load draft skills? | Yes, marked "(draft)" in their prompt index |
| 2 | Is a slug renameable? | No; rename means a new skill. Links and run history stay attached to the id |
| 3 | Dependency edge kind (SPEC §7.4 has none) | `uses` with `data.rel = "builds_on"` |
| 4 | What does OE's `stats.skills` count? | Unverified; shown as an informational stat, never compared or asserted |
| 5 | Skills index cap in the prompt | 50 skills, 8,000 chars, most-run first |
| 6 | Import update policy | Changed skills update only when the switch is on |
