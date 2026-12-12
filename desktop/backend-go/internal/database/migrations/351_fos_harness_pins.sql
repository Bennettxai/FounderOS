-- FounderOS 2.2 S (spec/v3/workstreams/S-security.md §3 H5, §9; item S-H-07):
-- harness binaries pinned by place (Q-S-1).
--
-- When the owner confirms a launch, the binary's realpath is pinned for that
-- preset on that Mac. A later launch whose realpath differs asks again
-- (needs_confirm). The sha256 is recorded for forensics, never enforced:
-- harnesses update themselves often, and a hash pin would ask every week.
--
-- A pin belongs to one machine: machine_id must be an own_machine row of the
-- same workspace (checked by the trigger below, because a CHECK can't see
-- another row), and the preset must be the same workspace's. A pin made on
-- Mac A says nothing about Mac B. realpath is machine-local data (SPEC §6):
-- it is never shown to a guest or another machine, and fos_share gets no
-- grant here (migration 352 revokes it explicitly once the role exists).

CREATE TABLE IF NOT EXISTS fos_harness_pins (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    machine_id    uuid NOT NULL REFERENCES fos_computers(id) ON DELETE CASCADE,
    preset_id     uuid NOT NULL REFERENCES fos_term_presets(id) ON DELETE CASCADE,
    realpath      text NOT NULL CHECK (char_length(realpath) BETWEEN 2 AND 1024 AND left(realpath, 1) = '/'
                                       AND realpath !~ '[[:cntrl:]]'),
    sha256        text CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
    confirmed_by  text NOT NULL CHECK (char_length(confirmed_by) BETWEEN 1 AND 255),
    confirmed_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT fos_harness_pins_place_key UNIQUE (workspace_id, machine_id, preset_id)
);

-- The machine is this workspace's own_machine row, and the preset is this
-- workspace's. Runs as the caller, so under fos_app it sees only the
-- current workspace's rows; the workspace_id comparison holds for any role.
CREATE OR REPLACE FUNCTION fos_harness_pins_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $fn$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM fos_computers c
                   WHERE c.id = NEW.machine_id AND c.workspace_id = NEW.workspace_id AND c.kind = 'own_machine') THEN
        RAISE EXCEPTION 'founderos: a harness pin needs this workspace''s own_machine row' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM fos_term_presets p
                   WHERE p.id = NEW.preset_id AND p.workspace_id = NEW.workspace_id) THEN
        RAISE EXCEPTION 'founderos: a harness pin needs this workspace''s preset' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
END
$fn$;
REVOKE ALL ON FUNCTION fos_harness_pins_scope() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_fos_harness_pins_scope ON fos_harness_pins;
CREATE TRIGGER trg_fos_harness_pins_scope BEFORE INSERT OR UPDATE ON fos_harness_pins
    FOR EACH ROW EXECUTE FUNCTION fos_harness_pins_scope();

SELECT fos_apply_tenancy('fos_harness_pins');

DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fos_share') THEN
        EXECUTE 'REVOKE ALL ON fos_harness_pins FROM fos_share';
    END IF;
END $$;
