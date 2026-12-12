-- FounderOS 2.2 T (T-terminals.md §3.9, §5; items T-30, T-46, T-49): agent
-- presets as data (K10 Preset). There is no env column, here or in the
-- schema (D45): a harness signs in with its own login. Go's validator
-- refuses any argument on S's bypass-flag list before a row is written (422
-- bypass_flag), in seeds, imports and edits.
--
-- Seeds (Paradev's 19 ids, builtin, source 'seed') are written by Go on the
-- first Terminals open in a workspace, so a fresh install stays blank.
-- Imported presets carry the machine they came from, so re-import is
-- idempotent on (machine_id, source, source_id), as K10 says.

-- A JSON array of at most max_items strings, each at most 512 characters.
CREATE OR REPLACE FUNCTION fos_term_args_ok(a jsonb, max_items integer)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $fn$
    SELECT a IS NULL OR (
        jsonb_typeof(a) = 'array'
        AND jsonb_array_length(a) <= max_items
        AND NOT EXISTS (
            SELECT 1 FROM jsonb_array_elements(a) e
            WHERE jsonb_typeof(e) <> 'string' OR char_length(e #>> '{}') > 512
        )
    )
$fn$;

CREATE TABLE IF NOT EXISTS fos_term_presets (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- UUID v7, made in Go
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    machine_id        uuid REFERENCES fos_computers(id) ON DELETE CASCADE,  -- imported rows only
    source            text NOT NULL CHECK (source IN ('seed', 'manual', 'paradev-v2', 'paradev-v1', 'orca')),
    source_id         text CHECK (source_id IS NULL OR source_id ~ '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$'),
    label             text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
    command           text NOT NULL CHECK (char_length(command) BETWEEN 1 AND 256),
    args              jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (args IS NOT NULL AND fos_term_args_ok(args, 32)),
    prompt_transport  text NOT NULL DEFAULT 'argument' CHECK (prompt_transport IN ('argument', 'stdin')),
    prompt_args       jsonb CHECK (fos_term_args_ok(prompt_args, 16)),
    resume_args       jsonb CHECK (fos_term_args_ok(resume_args, 16)),
    fork_args         jsonb CHECK (fos_term_args_ok(fork_args, 16)),
    session_id_args   jsonb CHECK (fos_term_args_ok(session_id_args, 16)),
    enabled           boolean NOT NULL DEFAULT true,
    builtin           boolean NOT NULL DEFAULT false,
    created_by        text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    CHECK (builtin = (source = 'seed')),
    CHECK ((source IN ('seed', 'manual')) = (machine_id IS NULL)),
    CHECK ((source = 'manual') = (source_id IS NULL))
);
-- One row per seed id per workspace; one row per imported config per machine.
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_term_presets_seed
    ON fos_term_presets (workspace_id, source_id) WHERE source = 'seed';
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_term_presets_import
    ON fos_term_presets (workspace_id, machine_id, source, source_id) WHERE machine_id IS NOT NULL;
DROP TRIGGER IF EXISTS trg_fos_term_presets_touch ON fos_term_presets;
CREATE TRIGGER trg_fos_term_presets_touch BEFORE UPDATE ON fos_term_presets
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_term_presets');

DO $$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fos_term_sessions_preset_fk') THEN
        ALTER TABLE fos_term_sessions ADD CONSTRAINT fos_term_sessions_preset_fk
            FOREIGN KEY (preset_id) REFERENCES fos_term_presets(id) ON DELETE SET NULL;
    END IF;
END $$;
