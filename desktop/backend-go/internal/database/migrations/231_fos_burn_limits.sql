-- FounderOS 2.1 W04 (W04 §5, W04-06): the official plan gauges a provider
-- reported (Codex rate_limits), one row per machine, plan and window. A
-- window that has already reset no longer describes the plan, so the reader
-- never shows it (GladOS does the same). No guessed limits live here.
CREATE TABLE IF NOT EXISTS fos_burn_limits (
    workspace_id    uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    machine_ref     uuid NOT NULL REFERENCES fos_burn_machines(id) ON DELETE CASCADE,
    plan            text NOT NULL CHECK (plan IN ('claude', 'codex')),
    "window"        text NOT NULL CHECK ("window" IN ('session', 'weekly')),
    used_pct        numeric(5,2) NOT NULL CHECK (used_pct >= 0 AND used_pct <= 100),
    window_minutes  int NOT NULL CHECK (window_minutes > 0),
    resets_at       timestamptz NULL,
    read_at         timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, machine_ref, plan, "window")
);
SELECT fos_apply_tenancy('fos_burn_limits');
REVOKE DELETE ON fos_burn_limits FROM fos_app;
