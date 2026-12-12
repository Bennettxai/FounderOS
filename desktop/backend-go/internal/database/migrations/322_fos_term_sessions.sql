-- FounderOS 2.2 T (T-terminals.md §5; items T-36 to T-40, T-49): terminal
-- sessions, local (a PTY in this Mac's daemon) or cloud (M06's exec stream
-- on a computer). A row holds state, never bytes: no output, input, env or
-- token. status moves only on PTY signals (T-36) and goes out as
-- terminal.status, to members only.
--
-- visibility = 'workspace' lets other members see a cloud session's view
-- mirror (D48); a local session can't be shared at all (K2: terminal_local
-- is never shareable), so the CHECK keeps it private. Its fos_share policy is
-- migration 327, in P4 after M's 315 creates the role (CR64).

CREATE TABLE IF NOT EXISTS fos_term_sessions (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- UUID v7, made in Go
    workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    term_workspace_id   uuid REFERENCES fos_term_workspaces(id) ON DELETE SET NULL,
    transport           text NOT NULL CHECK (transport IN ('local', 'cloud')),
    machine_id          uuid REFERENCES fos_computers(id) ON DELETE CASCADE,  -- local: this Mac's own_machine row
    computer_id         uuid REFERENCES fos_computers(id) ON DELETE CASCADE,  -- cloud: the computer
    daemon_session_id   text CHECK (daemon_session_id IS NULL OR daemon_session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
    title               text NOT NULL DEFAULT 'Terminal' CHECK (char_length(title) BETWEEN 1 AND 120),
    preset_id           uuid,  -- FK added by 324
    harness_session_id  uuid,
    status              text NOT NULL DEFAULT 'idle'
                        CHECK (status IN ('idle', 'working', 'needs_attention', 'finished', 'exited')),
    exit_code           integer,
    ended_reason        text CHECK (ended_reason IS NULL OR ended_reason ~ '^[a-z][a-z0-9_]{0,63}$'),
    visibility          text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'workspace')),
    created_by          text NOT NULL CHECK (char_length(created_by) BETWEEN 1 AND 255),
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    ended_at            timestamptz,
    CHECK ((transport = 'local') = (machine_id IS NOT NULL AND computer_id IS NULL)),
    CHECK ((transport = 'cloud') = (computer_id IS NOT NULL AND machine_id IS NULL)),
    CHECK (transport = 'cloud' OR visibility = 'private'),
    CHECK ((status = 'exited') = (ended_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_fos_term_sessions_ws
    ON fos_term_sessions (workspace_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_fos_term_sessions_tw
    ON fos_term_sessions (workspace_id, term_workspace_id) WHERE ended_at IS NULL;
DROP TRIGGER IF EXISTS trg_fos_term_sessions_touch ON fos_term_sessions;
CREATE TRIGGER trg_fos_term_sessions_touch BEFORE UPDATE ON fos_term_sessions
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_term_sessions');
