-- FounderOS M06 (1 of 5): the one machine registry (spec/modules/M06-compute.md
-- §4.3, SPEC §8.1 R1): cloud computers, cloud sandboxes and the owner's Macs.

CREATE TABLE IF NOT EXISTS fos_computers (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id           uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind                   text NOT NULL CHECK (kind IN ('miosa_computer', 'miosa_sandbox', 'own_machine')),
    role                   text NOT NULL DEFAULT 'general' CHECK (role IN ('general', 'studio_worker')),
    name                   text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
    provider_id            text,
    provider_name          text,
    provider_prev_ids      text[] NOT NULL DEFAULT '{}',
    superseded_by          uuid REFERENCES fos_computers(id) ON DELETE SET NULL,
    template               text,
    size                   text CHECK (size IS NULL OR size IN ('xs', 'small', 'medium', 'large', 'xl')),
    region                 text,
    cpu_count              integer,
    memory_mb              integer,
    disk_gb                integer,
    status                 text NOT NULL CHECK (status IN ('making', 'starting', 'running', 'stopping', 'asleep',
                               'stopped', 'waiting', 'offline', 'error', 'gone', 'unknown')),
    provider_status        text,
    status_reason          text,
    status_at              timestamptz NOT NULL DEFAULT now(),
    assigned_kind          text NOT NULL DEFAULT 'none' CHECK (assigned_kind IN ('none', 'agent', 'studio', 'person')),
    assigned_id            text,
    cost_cents_per_hour    numeric(10,2),
    paused_cents_per_hour  numeric(10,2),
    rate_source            text CHECK (rate_source IS NULL OR rate_source IN ('sandbox_usage', 'sessions', 'pricing')),
    rate_at                timestamptz,
    ttl_expires_at         timestamptz,
    always_on              boolean NOT NULL DEFAULT false,
    idle_stop_min          integer NOT NULL DEFAULT 30 CHECK (idle_stop_min BETWEEN 5 AND 1440),
    auto_off_since         timestamptz,
    idle_since             timestamptz,  -- when running_job_id last cleared (idle sleep clock; not in §4.3, added for §6.5)
    last_seen_at           timestamptz,
    caps                   text[] NOT NULL DEFAULT '{}',
    bundle_version         text,
    self_check             jsonb,
    running_job_id         uuid,
    platform               text,
    hostname               text,
    tags                   text[] NOT NULL DEFAULT '{}',
    created_by_kind        text NOT NULL DEFAULT 'user' CHECK (created_by_kind IN ('user', 'agent', 'system')),
    created_by             text,
    created_at             timestamptz NOT NULL DEFAULT now(),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    deleted_at             timestamptz,
    CHECK ((assigned_kind IN ('agent', 'person')) = (assigned_id IS NOT NULL)),
    CHECK (kind <> 'own_machine' OR provider_id IS NULL),
    CHECK (caps <@ ARRAY['edit', 'train', 'render', 'grade', 'post']::text[]),
    CHECK (cardinality(tags) <= 20)
);

-- Tag format: each tag matches ^[a-z0-9][a-z0-9-]{0,31}$ (a CHECK can't hold a
-- subquery, so a trigger checks it).
CREATE OR REPLACE FUNCTION fos_computers_check_tags() RETURNS trigger
LANGUAGE plpgsql AS $fn$
DECLARE
    t text;
BEGIN
    FOREACH t IN ARRAY coalesce(NEW.tags, '{}') LOOP
        IF t !~ '^[a-z0-9][a-z0-9-]{0,31}$' THEN
            RAISE EXCEPTION 'fos_computers: bad tag %', t USING ERRCODE = 'check_violation';
        END IF;
    END LOOP;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_computers_tags ON fos_computers;
CREATE TRIGGER fos_computers_tags BEFORE INSERT OR UPDATE OF tags ON fos_computers
    FOR EACH ROW EXECUTE FUNCTION fos_computers_check_tags();

CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_computers_provider
    ON fos_computers (workspace_id, kind, provider_id) WHERE provider_id IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fos_computers_status ON fos_computers (workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_fos_computers_assigned ON fos_computers (workspace_id, assigned_kind, assigned_id);
CREATE INDEX IF NOT EXISTS idx_fos_computers_tags ON fos_computers USING gin (tags);

DROP TRIGGER IF EXISTS fos_computers_touch ON fos_computers;
CREATE TRIGGER fos_computers_touch BEFORE UPDATE ON fos_computers
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_computers');
