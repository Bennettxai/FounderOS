-- FounderOS 2.2 P (spec/v3/workstreams/P-apps.md §12): the modules a member
-- pins to the rail under Apps, in order, at most 6 (Q-P-6). module is
-- checked against the embedded registry in Go, not a CHECK, so a new module
-- needs no migration. A pin to a module switched off in fos_modules is
-- hidden, not deleted. Guests never read pins: no fos_share policy. 346 to
-- 349 stay reserved for P.

CREATE TABLE IF NOT EXISTS fos_app_pins (
    workspace_id uuid        NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id      text        NOT NULL,
    module       text        NOT NULL,
    position     smallint    NOT NULL CHECK (position BETWEEN 0 AND 5),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id, module),
    UNIQUE (workspace_id, user_id, position)
);
SELECT fos_apply_tenancy('fos_app_pins');
