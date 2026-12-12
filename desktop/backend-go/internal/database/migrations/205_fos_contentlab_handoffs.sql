-- FounderOS M03 Content Lab §4.1, 3 of 3: Send to Studio is the origin
-- record of a Studio idea made from a Lab idea (§6.10, §11 Q4). Unique per
-- Lab idea, so a second send returns the first Studio idea.
CREATE TABLE IF NOT EXISTS fos_lab_handoffs (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    cintel_idea_id uuid NOT NULL,
    studio_idea_id uuid NOT NULL,
    sent_by        text,
    sent_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, cintel_idea_id)
);
SELECT fos_apply_tenancy('fos_lab_handoffs');
