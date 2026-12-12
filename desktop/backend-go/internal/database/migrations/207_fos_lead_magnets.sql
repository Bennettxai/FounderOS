-- FounderOS M04 Funnel (2 of 3): the lead magnets register
-- (spec/modules/M04-funnel.md §3.8, §4). FounderOS registers pages; it never
-- builds or hosts them. A live URL is https only, with a host and no
-- username or password in it (checked here and in the service).
-- went_live_at is set the first time status becomes live and never cleared.

CREATE TABLE IF NOT EXISTS fos_lead_magnets (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id  uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
    offer         text NOT NULL CHECK (char_length(offer) <= 2000),
    live_url      text CHECK (live_url IS NULL OR (live_url ~ '^https://[^/@]+(/|$)' AND char_length(live_url) <= 2048)),
    destination   text NOT NULL CHECK (destination IN ('email', 'booking')),
    campaign      text CHECK (campaign IS NULL OR char_length(campaign) <= 200),
    status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'live', 'paused', 'archived')),
    went_live_at  timestamptz,
    notes         text CHECK (notes IS NULL OR char_length(notes) <= 4000),
    created_by    text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    CHECK (status <> 'live' OR went_live_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_fos_lead_magnets_status ON fos_lead_magnets (workspace_id, status);
CREATE INDEX IF NOT EXISTS idx_fos_lead_magnets_created ON fos_lead_magnets (workspace_id, created_at DESC, id DESC);
SELECT fos_apply_tenancy('fos_lead_magnets');
