-- FounderOS M05 Agents and Chat (2 of 3): threads and messages
-- (spec/modules/M05-agents-chat.md §4, SPEC §8.1 R13).
--
-- Private rows. A direct thread belongs to one member: on top of the §6.2
-- workspace policy, a RESTRICTIVE policy hides it from everyone else, owner
-- role included. Messages inherit their thread's visibility through a
-- second restrictive policy (the parent must be visible).
--
-- R13: deleted_at is the soft delete; edited_at marks an edited last
-- message, and hidden_at the replies an edit superseded.

CREATE TABLE IF NOT EXISTS fos_threads (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    kind                text NOT NULL CHECK (kind IN ('team', 'direct')),
    agent_id            uuid REFERENCES fos_agents(id) ON DELETE CASCADE,
    owner_user_id       text,
    context_key         text CHECK (context_key IS NULL OR length(context_key) BETWEEN 1 AND 120),
    title               text NOT NULL DEFAULT '' CHECK (length(title) <= 200),
    memory_enabled      boolean NOT NULL DEFAULT true,
    next_seq            bigint NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
    message_count       integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
    last_message_at     timestamptz,
    last_committed_seq  bigint NOT NULL DEFAULT 0 CHECK (last_committed_seq >= 0),
    archived_at         timestamptz,
    deleted_at          timestamptz,
    created_by          text,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    CHECK (
        (kind = 'team' AND agent_id IS NULL AND owner_user_id IS NULL AND context_key IS NULL AND deleted_at IS NULL)
        OR (kind = 'direct' AND agent_id IS NOT NULL AND owner_user_id IS NOT NULL)
    )
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_threads_team ON fos_threads (workspace_id) WHERE kind = 'team';
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_threads_direct ON fos_threads (workspace_id, owner_user_id, agent_id, coalesce(context_key, ''))
    WHERE kind = 'direct' AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_fos_threads_recent ON fos_threads (workspace_id, last_message_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_fos_threads_agent ON fos_threads (workspace_id, agent_id);
DROP TRIGGER IF EXISTS fos_threads_touch ON fos_threads;
CREATE TRIGGER fos_threads_touch BEFORE UPDATE ON fos_threads
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_threads');
DROP POLICY IF EXISTS fos_threads_private ON fos_threads;
CREATE POLICY fos_threads_private ON fos_threads AS RESTRICTIVE
    USING (owner_user_id IS NULL OR owner_user_id = current_setting('app.user_id', true))
    WITH CHECK (owner_user_id IS NULL OR owner_user_id = current_setting('app.user_id', true));

CREATE TABLE IF NOT EXISTS fos_messages (
    id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id     uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    thread_id        uuid NOT NULL REFERENCES fos_threads(id) ON DELETE CASCADE,
    seq              bigint NOT NULL CHECK (seq >= 1),
    role             text NOT NULL CHECK (role IN ('user', 'assistant', 'tool', 'receipt', 'system')),
    author_user_id   text,
    agent_id         uuid REFERENCES fos_agents(id) ON DELETE SET NULL,
    run_id           uuid,
    content          text NOT NULL DEFAULT '' CHECK (length(content) <= 200000 AND (role <> 'user' OR length(content) <= 32000)),
    parts            jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(parts) = 'array'),
    routed_agent_id  uuid REFERENCES fos_agents(id) ON DELETE SET NULL,
    route_reason     text CHECK (route_reason IS NULL OR route_reason IN
                     ('mention', 'conductor', 'keyword', 'fallback', 'direct', 'broadcast', 'dispatch')),
    route_note       text CHECK (route_note IS NULL OR length(route_note) <= 300),
    screen_context   jsonb,
    status           text NOT NULL DEFAULT 'done' CHECK (status IN ('sent', 'streaming', 'done', 'failed', 'cancelled')),
    error_code       text,
    error_message    text CHECK (error_message IS NULL OR length(error_message) <= 2000),
    edited_at        timestamptz,
    hidden_at        timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now(),
    UNIQUE (thread_id, seq),
    CHECK (role <> 'user' OR author_user_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_messages_thread ON fos_messages (workspace_id, thread_id, seq DESC);
CREATE INDEX IF NOT EXISTS idx_fos_messages_run ON fos_messages (workspace_id, run_id) WHERE run_id IS NOT NULL;
DROP TRIGGER IF EXISTS fos_messages_touch ON fos_messages;
CREATE TRIGGER fos_messages_touch BEFORE UPDATE ON fos_messages
    FOR EACH ROW EXECUTE FUNCTION fos_touch_updated_at();
SELECT fos_apply_tenancy('fos_messages');
DROP POLICY IF EXISTS fos_messages_parent ON fos_messages;
CREATE POLICY fos_messages_parent ON fos_messages AS RESTRICTIVE
    USING (EXISTS (SELECT 1 FROM fos_threads p WHERE p.id = thread_id))
    WITH CHECK (EXISTS (SELECT 1 FROM fos_threads p WHERE p.id = thread_id));
