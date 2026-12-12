-- FounderOS M01 Home (spec/modules/M01-home.md §4.1): each member's own Home
-- preferences, the cards they hid and when they finished the tour. Prefs are
-- private to their user: on top of the workspace policy, a RESTRICTIVE policy
-- shows a row only to the user it belongs to (app.user_id, set by
-- WithWorkspaceTx), so one member can't read another's.

CREATE TABLE IF NOT EXISTS fos_home_prefs (
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id       text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
    hidden_cards  text[] NOT NULL DEFAULT '{}'
                  CHECK (hidden_cards <@ ARRAY['team', 'outputs', 'quick_actions']::text[]),
    tour_done_at  timestamptz,
    updated_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, user_id)
);
SELECT fos_apply_tenancy('fos_home_prefs');
DROP POLICY IF EXISTS fos_home_prefs_own ON fos_home_prefs;
CREATE POLICY fos_home_prefs_own ON fos_home_prefs AS RESTRICTIVE
    USING (user_id = current_setting('app.user_id', true))
    WITH CHECK (user_id = current_setting('app.user_id', true));
