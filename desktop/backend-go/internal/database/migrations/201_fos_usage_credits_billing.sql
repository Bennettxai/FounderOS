-- FounderOS M11 ledger (2 of 2): MIOSA credit snapshots, provider pull marks,
-- and the Stripe billing cache (spec/modules/M11-usage.md §4.2).

CREATE TABLE IF NOT EXISTS fos_credit_snapshots (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    polled_at         timestamptz NOT NULL DEFAULT now(),
    state             text NOT NULL CHECK (state IN ('live', 'error', 'not_set_up')),
    balance_credits   numeric(18,4),
    expires_at        timestamptz,
    period_start      timestamptz,
    period_end        timestamptz,
    compute_credits   numeric(18,4),
    ai_credits        numeric(18,4),
    total_credits     numeric(18,4),
    unmapped_credits  numeric(18,4),
    error             text,
    request_id        text
);
CREATE INDEX IF NOT EXISTS idx_fos_credit_snapshots ON fos_credit_snapshots (workspace_id, polled_at DESC);
SELECT fos_apply_tenancy('fos_credit_snapshots');

-- Attribution is frozen at first sight of a session.
CREATE TABLE IF NOT EXISTS fos_usage_provider_marks (
    workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    provider          text NOT NULL,
    ref               text NOT NULL,
    computer_id       uuid,
    agent_id          uuid,
    module            text,
    user_id           text,
    recorded_credits  numeric(18,4) NOT NULL DEFAULT 0,
    seq               integer NOT NULL DEFAULT 0,
    closed            boolean NOT NULL DEFAULT false,
    first_seen_at     timestamptz NOT NULL DEFAULT now(),
    last_seen_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, provider, ref)
);
SELECT fos_apply_tenancy('fos_usage_provider_marks');

CREATE TABLE IF NOT EXISTS fos_billing_accounts (
    workspace_id          uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    stripe_customer_id    text,
    subscription_id       text,
    price_id              text,
    plan                  text CHECK (plan IS NULL OR plan IN ('pro', 'growth', 'business')),
    status                text NOT NULL DEFAULT 'none' CHECK (status IN ('none', 'trialing', 'active', 'past_due',
                              'canceled', 'unpaid', 'incomplete')),
    current_period_end    timestamptz,
    cancel_at_period_end  boolean NOT NULL DEFAULT false,
    livemode              boolean NOT NULL DEFAULT false,
    synced_at             timestamptz,
    sync_error            text
);
SELECT fos_apply_tenancy('fos_billing_accounts');

CREATE TABLE IF NOT EXISTS fos_billing_invoices (
    workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    stripe_invoice_id   text NOT NULL,
    number              text,
    status              text,
    amount_due          bigint,
    amount_paid         bigint,
    currency            text,
    created_at          timestamptz,
    hosted_invoice_url  text,
    invoice_pdf         text,
    synced_at           timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, stripe_invoice_id)
);
SELECT fos_apply_tenancy('fos_billing_invoices');
