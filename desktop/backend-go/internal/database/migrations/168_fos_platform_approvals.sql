-- FounderOS X07 (3 of 4): the approvals queue (SPEC §6.10, §7.1).
--
-- Decide once and run once are enforced here as well as in Go:
--   * a decided row never changes status again;
--   * executed_at is write-once (the "unique executed_at"): once set it can't
--     change, so an approval can record exactly one execution;
--   * exec_started_at is the in-flight lock, claimed with a conditional UPDATE.

CREATE TABLE IF NOT EXISTS fos_approvals (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id       uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind               text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_.]{0,63}$'),
    action_class       text NOT NULL CHECK (action_class IN ('read', 'write', 'spend', 'send', 'destroy')),
    subject_kind       text,
    subject_id         text,
    summary            text NOT NULL DEFAULT '' CHECK (length(summary) <= 500),
    statement          text CHECK (statement IS NULL OR length(statement) <= 1000),
    payload            jsonb NOT NULL DEFAULT '{}'::jsonb,
    estimate_cents     numeric(14,4) CHECK (estimate_cents IS NULL OR estimate_cents >= 0),
    requested_by_kind  text NOT NULL CHECK (requested_by_kind IN ('user', 'agent', 'system', 'machine')),
    requested_by_id    text,
    thread_id          uuid,
    min_role           text NOT NULL DEFAULT 'member' CHECK (min_role IN ('owner', 'admin', 'manager', 'member')),
    href               text,
    status             text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'cancelled')),
    decided_by         text,
    decided_at         timestamptz,
    reason             text CHECK (reason IS NULL OR length(reason) <= 2000),
    created_at         timestamptz NOT NULL DEFAULT now(),
    expires_at         timestamptz NOT NULL,
    exec_started_at    timestamptz,
    executed_at        timestamptz,
    exec_result        jsonb,
    exec_error         text,
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    CHECK (executed_at IS NULL OR status = 'approved'),
    CHECK (expires_at > created_at)
);
CREATE INDEX IF NOT EXISTS idx_fos_approvals_status ON fos_approvals (workspace_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_approvals_pending_expiry ON fos_approvals (workspace_id, expires_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_fos_approvals_thread ON fos_approvals (workspace_id, thread_id) WHERE thread_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_fos_approvals_subject ON fos_approvals (workspace_id, subject_kind, subject_id);

CREATE OR REPLACE FUNCTION fos_approvals_guard() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
    IF OLD.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status THEN
        RAISE EXCEPTION 'approval % is already %', OLD.id, OLD.status;
    END IF;
    IF OLD.executed_at IS NOT NULL AND NEW.executed_at IS DISTINCT FROM OLD.executed_at THEN
        RAISE EXCEPTION 'approval % has already run', OLD.id;
    END IF;
    IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.kind IS DISTINCT FROM OLD.kind
       OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
        RAISE EXCEPTION 'approval % payload is immutable', OLD.id;
    END IF;
    RETURN NEW;
END
$fn$;
DROP TRIGGER IF EXISTS fos_approvals_guard ON fos_approvals;
CREATE TRIGGER fos_approvals_guard BEFORE UPDATE ON fos_approvals
    FOR EACH ROW EXECUTE FUNCTION fos_approvals_guard();
SELECT fos_apply_tenancy('fos_approvals');
