-- FounderOS M07 Brain (3 of 3): Ask history (spec/modules/M07-brain.md §4,
-- §6.5). Asks are private to the asker: on top of the workspace policy, a
-- RESTRICTIVE policy shows a row only to the user who asked
-- (app.user_id, set by WithWorkspaceTx).

CREATE TABLE IF NOT EXISTS fos_brain_asks (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id         text NOT NULL CHECK (length(user_id) BETWEEN 1 AND 128),
    question        text NOT NULL CHECK (length(btrim(question)) BETWEEN 1 AND 2000),
    answer          text NOT NULL DEFAULT '',
    rag_source      text CHECK (rag_source IS NULL OR rag_source IN ('wiki', 'chunks', 'memory', 'empty', 'context_package')),
    sources         jsonb NOT NULL DEFAULT '[]'::jsonb,
    used            jsonb NOT NULL DEFAULT '{}'::jsonb,
    model           text,
    status          text NOT NULL DEFAULT 'streaming' CHECK (status IN ('streaming', 'done', 'empty', 'failed', 'cancelled')),
    error_code      text,
    error_message   text CHECK (error_message IS NULL OR length(error_message) <= 2000),
    usage_event_id  uuid,
    elapsed_ms      integer CHECK (elapsed_ms IS NULL OR elapsed_ms >= 0),
    created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fos_brain_asks_user ON fos_brain_asks (workspace_id, user_id, created_at DESC, id DESC);
SELECT fos_apply_tenancy('fos_brain_asks');
DROP POLICY IF EXISTS fos_brain_asks_private ON fos_brain_asks;
CREATE POLICY fos_brain_asks_private ON fos_brain_asks AS RESTRICTIVE
    USING (user_id = current_setting('app.user_id', true))
    WITH CHECK (user_id = current_setting('app.user_id', true));
