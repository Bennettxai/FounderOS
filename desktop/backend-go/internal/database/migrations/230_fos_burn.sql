-- FounderOS 2.1 W04 (spec/v2/workstreams/W04-home-usage.md §5, W04-06): token
-- burn, the Claude Code and Codex usage the year grid draws.
--
-- Burn is input + output + cache writes. Cache reads are stored, never
-- counted. Burn is not spend: nothing here is a ledger row, and the ledger
-- (fos_usage_events) never reads these tables.
--
-- No row holds a path, a working directory or any transcript text: the
-- parser (internal/founderos/burn/parse) returns only numbers, a model name,
-- a day and a lane. A machine says only whether each source folder exists.
--
-- Only burn.Store writes fos_burn_daily: Fold (a GREATEST upsert, because
-- Claude Code deletes transcripts after about 30 days, so a later pass can
-- only see less), Import (the GladOS history) and Generate (demo only).
-- fos_app may select, insert and update; nothing is deleted except by the
-- workspace cascade.

CREATE TABLE IF NOT EXISTS fos_burn_machines (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    source        text NOT NULL CHECK (source IN ('local', 'push', 'import')),
    machine_id    uuid NULL,
    sources       jsonb NOT NULL DEFAULT '{"claude": false, "codex": false}'::jsonb
                  CHECK (jsonb_typeof(sources) = 'object'
                         AND (sources - 'claude' - 'codex') = '{}'::jsonb),
    covered_from  date NULL,
    last_read_at  timestamptz NULL,
    last_error    text NULL CHECK (last_error IS NULL OR length(last_error) <= 300),
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, source, name)
);
CREATE INDEX IF NOT EXISTS idx_fos_burn_machines_workspace ON fos_burn_machines (workspace_id);
SELECT fos_apply_tenancy('fos_burn_machines');
REVOKE DELETE ON fos_burn_machines FROM fos_app;

CREATE TABLE IF NOT EXISTS fos_burn_daily (
    workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    machine_ref         uuid NOT NULL REFERENCES fos_burn_machines(id) ON DELETE CASCADE,
    plan                text NOT NULL CHECK (plan IN ('claude', 'codex')),
    day                 date NOT NULL,
    model               text NOT NULL DEFAULT '' CHECK (length(model) <= 120 AND model ~ '^[A-Za-z0-9._:/-]*$'),
    lane                text NOT NULL CHECK (lane IN ('board', 'sessions', 'terminal', 'automation', 'unknown')),
    input_tokens        bigint NULL CHECK (input_tokens IS NULL OR input_tokens >= 0),
    output_tokens       bigint NULL CHECK (output_tokens IS NULL OR output_tokens >= 0),
    cache_write_tokens  bigint NULL CHECK (cache_write_tokens IS NULL OR cache_write_tokens >= 0),
    cache_read_tokens   bigint NULL CHECK (cache_read_tokens IS NULL OR cache_read_tokens >= 0),
    burn                bigint NOT NULL CHECK (burn >= 0),
    first_read_at       timestamptz NOT NULL DEFAULT now(),
    last_read_at        timestamptz NOT NULL DEFAULT now(),
    -- The three burn parts are all null (an imported day total) or add up to burn.
    CHECK ((input_tokens IS NULL AND output_tokens IS NULL AND cache_write_tokens IS NULL)
        OR (input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND cache_write_tokens IS NOT NULL
            AND burn = input_tokens + output_tokens + cache_write_tokens)),
    PRIMARY KEY (workspace_id, machine_ref, plan, day, model, lane)
);
CREATE INDEX IF NOT EXISTS idx_fos_burn_daily_day ON fos_burn_daily (workspace_id, day);
SELECT fos_apply_tenancy('fos_burn_daily');
REVOKE DELETE ON fos_burn_daily FROM fos_app;
