-- FounderOS W14 (spec/v2/workstreams/W14-mobile.md §5): which notification
-- each decider got for an approval, so a decision, a cancel, a withdraw or
-- the expiry sweep can mark the others read and say why. Push subscriptions
-- and per-type push settings stay in upstream's push_subscriptions and
-- notification_preferences; this is W14's only table. 276 to 279 stay
-- reserved for W14.

CREATE TABLE IF NOT EXISTS fos_approval_notices (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    approval_id     uuid NOT NULL REFERENCES fos_approvals(id) ON DELETE CASCADE,
    user_id         text NOT NULL,
    -- upstream notifications.id; no foreign key across owners
    notification_id uuid NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    cleared_at      timestamptz,
    cleared_reason  text CHECK (cleared_reason IN ('approved', 'rejected', 'cancelled', 'withdrawn', 'expired'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_fos_approval_notices_user ON fos_approval_notices (approval_id, user_id);
CREATE INDEX IF NOT EXISTS idx_fos_approval_notices_ws ON fos_approval_notices (workspace_id, approval_id);
SELECT fos_apply_tenancy('fos_approval_notices');
