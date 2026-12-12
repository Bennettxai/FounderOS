-- FounderOS 2.1 W07 (spec/v2/workstreams/W07-skills.md §9, W07-14).
-- Each member's own Skills tree layout and grouping. The workspace policy
-- comes from fos_apply_tenancy; the restrictive policy keeps a row to its
-- own user (app.user_id, SET LOCAL by platform.WithWorkspaceTx), so no one
-- reads or writes another member's prefs.
CREATE TABLE IF NOT EXISTS fos_skills_view_prefs (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id       text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
    layout        text NOT NULL DEFAULT 'auto' CHECK (layout IN ('auto', 'radial', 'columns')),
    group_by      text NOT NULL DEFAULT 'domain' CHECK (group_by IN ('domain', 'department', 'agent')),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);
SELECT fos_apply_tenancy('fos_skills_view_prefs');
DROP POLICY IF EXISTS fos_skills_view_prefs_own ON fos_skills_view_prefs;
CREATE POLICY fos_skills_view_prefs_own ON fos_skills_view_prefs AS RESTRICTIVE
    USING (user_id = current_setting('app.user_id', true))
    WITH CHECK (user_id = current_setting('app.user_id', true));
