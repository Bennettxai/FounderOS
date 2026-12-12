-- ============================================================================
-- CINTEL SaaS Billing: Plans, Subscriptions, Usage Records, Credit Ledger
-- ============================================================================

-- 1. PLANS TABLE
-- Defines pricing tiers and their limits
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  price_monthly_cents INT NOT NULL,
  price_yearly_cents INT,
  stripe_price_id_monthly TEXT,
  stripe_price_id_yearly TEXT,

  -- Limits
  max_feeds INT NOT NULL,
  max_signals INT NOT NULL,
  analysis_credits_monthly INT NOT NULL,
  report_credits_monthly INT NOT NULL,
  max_workspaces INT DEFAULT 1,
  max_members_per_workspace INT DEFAULT 1,

  -- Feature flags
  has_feed_discovery BOOLEAN DEFAULT false,
  has_opml_import BOOLEAN DEFAULT false,
  has_outbound_feeds BOOLEAN DEFAULT false,
  has_ai_chat BOOLEAN DEFAULT false,
  has_api_access BOOLEAN DEFAULT false,
  has_custom_branding BOOLEAN DEFAULT false,

  -- Refresh rates
  min_refresh_interval TEXT DEFAULT '6h',

  is_active BOOLEAN DEFAULT true,
  sort_order INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 2. SUBSCRIPTIONS TABLE
-- Tracks who is on what plan
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES public.plans(id),
  status TEXT NOT NULL CHECK (status IN ('active', 'past_due', 'canceled', 'trialing')),
  stripe_subscription_id TEXT UNIQUE,
  stripe_customer_id TEXT,
  current_period_start TIMESTAMPTZ NOT NULL,
  current_period_end TIMESTAMPTZ NOT NULL,
  cancel_at_period_end BOOLEAN DEFAULT false,
  trial_end TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

-- 3. USAGE RECORDS TABLE
-- Tracks credits consumed per billing period
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.usage_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES public.workspaces(id) ON DELETE SET NULL,
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,

  feeds_count INT DEFAULT 0,
  signals_count INT DEFAULT 0,
  analysis_credits_used INT DEFAULT 0,
  report_credits_used INT DEFAULT 0,
  feed_fetches_count INT DEFAULT 0,

  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(user_id, period_start)
);

-- 4. CREDIT TRANSACTIONS TABLE
-- Detailed credit ledger for audit trail
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.credit_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  workspace_id UUID REFERENCES public.workspaces(id) ON DELETE SET NULL,
  credit_type TEXT NOT NULL CHECK (credit_type IN ('analysis', 'report', 'feed_fetch', 'api_call')),
  amount INT NOT NULL,
  balance_after INT NOT NULL,
  description TEXT,
  reference_id UUID,
  created_at TIMESTAMPTZ DEFAULT now()
);

-- ============================================================================
-- INDEXES
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_plans_slug ON public.plans(slug);
CREATE INDEX IF NOT EXISTS idx_plans_active ON public.plans(is_active, sort_order);

CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON public.subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON public.subscriptions(status) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe ON public.subscriptions(stripe_subscription_id);
CREATE INDEX IF NOT EXISTS idx_subscriptions_customer ON public.subscriptions(stripe_customer_id);

CREATE INDEX IF NOT EXISTS idx_usage_records_user_period ON public.usage_records(user_id, period_start DESC);
CREATE INDEX IF NOT EXISTS idx_usage_records_workspace ON public.usage_records(workspace_id);

CREATE INDEX IF NOT EXISTS idx_credit_transactions_user ON public.credit_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_transactions_type ON public.credit_transactions(credit_type, created_at DESC);

-- ============================================================================
-- TRIGGERS
-- ============================================================================
DROP TRIGGER IF EXISTS set_plans_updated_at ON public.plans;
CREATE TRIGGER set_plans_updated_at
  BEFORE UPDATE ON public.plans
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS set_subscriptions_updated_at ON public.subscriptions;
CREATE TRIGGER set_subscriptions_updated_at
  BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS set_usage_records_updated_at ON public.usage_records;
CREATE TRIGGER set_usage_records_updated_at
  BEFORE UPDATE ON public.usage_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- ROW LEVEL SECURITY
-- ============================================================================
ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usage_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;

-- Plans: readable by everyone (public pricing page)
CREATE POLICY "Anyone can read active plans"
  ON public.plans FOR SELECT
  USING (is_active = true);

-- Subscriptions: users can read their own
CREATE POLICY "Users can read own subscription"
  ON public.subscriptions FOR SELECT
  USING (auth.uid() = user_id);

-- Usage records: users can read their own
CREATE POLICY "Users can read own usage"
  ON public.usage_records FOR SELECT
  USING (auth.uid() = user_id);

-- Credit transactions: users can read their own
CREATE POLICY "Users can read own credit transactions"
  ON public.credit_transactions FOR SELECT
  USING (auth.uid() = user_id);

-- Service role can do everything (for webhooks and Edge Functions)
-- (Supabase service role bypasses RLS by default)

-- ============================================================================
-- SEED DEFAULT PLANS
-- ============================================================================
INSERT INTO public.plans (name, slug, price_monthly_cents, price_yearly_cents, max_feeds, max_signals, analysis_credits_monthly, report_credits_monthly, max_workspaces, max_members_per_workspace, has_feed_discovery, has_opml_import, has_outbound_feeds, has_ai_chat, has_api_access, has_custom_branding, min_refresh_interval, sort_order)
VALUES
  ('Free', 'free', 0, NULL, 25, 5, 100, 5, 1, 1, false, false, false, false, false, false, '24h', 0),
  ('Starter', 'starter', 2900, 27900, 100, 25, 1000, 30, 1, 3, true, true, false, false, false, false, '6h', 1),
  ('Pro', 'pro', 7900, 75900, 500, 100, 10000, 100, 3, 10, true, true, true, true, false, false, '2h', 2),
  ('Business', 'business', 19900, 190900, 1000, 500, 50000, 500, 10, 50, true, true, true, true, true, true, '1h', 3),
  ('Enterprise', 'enterprise', 0, NULL, -1, -1, -1, -1, -1, -1, true, true, true, true, true, true, '15min', 4)
ON CONFLICT (slug) DO NOTHING;

-- ============================================================================
-- RPC: Get user's active subscription with plan details
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_user_subscription(p_user_id UUID)
RETURNS TABLE (
  subscription_id UUID,
  plan_id UUID,
  plan_name TEXT,
  plan_slug TEXT,
  status TEXT,
  current_period_start TIMESTAMPTZ,
  current_period_end TIMESTAMPTZ,
  cancel_at_period_end BOOLEAN,
  max_feeds INT,
  max_signals INT,
  analysis_credits_monthly INT,
  report_credits_monthly INT,
  max_workspaces INT,
  max_members_per_workspace INT,
  has_feed_discovery BOOLEAN,
  has_opml_import BOOLEAN,
  has_outbound_feeds BOOLEAN,
  has_ai_chat BOOLEAN,
  has_api_access BOOLEAN,
  has_custom_branding BOOLEAN,
  min_refresh_interval TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT
    s.id AS subscription_id,
    p.id AS plan_id,
    p.name AS plan_name,
    p.slug AS plan_slug,
    s.status,
    s.current_period_start,
    s.current_period_end,
    s.cancel_at_period_end,
    p.max_feeds,
    p.max_signals,
    p.analysis_credits_monthly,
    p.report_credits_monthly,
    p.max_workspaces,
    p.max_members_per_workspace,
    p.has_feed_discovery,
    p.has_opml_import,
    p.has_outbound_feeds,
    p.has_ai_chat,
    p.has_api_access,
    p.has_custom_branding,
    p.min_refresh_interval
  FROM public.subscriptions s
  JOIN public.plans p ON s.plan_id = p.id
  WHERE s.user_id = p_user_id
    AND s.status IN ('active', 'trialing')
  ORDER BY s.created_at DESC
  LIMIT 1;
$$;

-- ============================================================================
-- RPC: Get usage for current billing period
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_current_usage(p_user_id UUID)
RETURNS TABLE (
  feeds_count INT,
  signals_count INT,
  analysis_credits_used INT,
  report_credits_used INT,
  feed_fetches_count INT,
  period_start DATE,
  period_end DATE
)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT
    COALESCE(ur.feeds_count, 0),
    COALESCE(ur.signals_count, 0),
    COALESCE(ur.analysis_credits_used, 0),
    COALESCE(ur.report_credits_used, 0),
    COALESCE(ur.feed_fetches_count, 0),
    COALESCE(ur.period_start, CURRENT_DATE),
    COALESCE(ur.period_end, (CURRENT_DATE + INTERVAL '30 days')::DATE)
  FROM public.usage_records ur
  WHERE ur.user_id = p_user_id
    AND ur.period_start <= CURRENT_DATE
    AND ur.period_end >= CURRENT_DATE
  ORDER BY ur.period_start DESC
  LIMIT 1;
$$;

-- ============================================================================
-- RPC: Check and consume a credit (atomic operation)
-- Returns true if credit was consumed, false if insufficient
-- ============================================================================
CREATE OR REPLACE FUNCTION public.check_and_consume_credit(
  p_user_id UUID,
  p_credit_type TEXT,
  p_amount INT DEFAULT 1,
  p_workspace_id UUID DEFAULT NULL,
  p_description TEXT DEFAULT NULL,
  p_reference_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_plan_slug TEXT;
  v_limit INT;
  v_used INT;
  v_period_start DATE;
  v_period_end DATE;
  v_balance INT;
BEGIN
  -- Get user's active plan
  SELECT p.slug, s.current_period_start::DATE, s.current_period_end::DATE,
    CASE p_credit_type
      WHEN 'analysis' THEN p.analysis_credits_monthly
      WHEN 'report' THEN p.report_credits_monthly
      ELSE -1  -- unlimited for untracked types
    END
  INTO v_plan_slug, v_period_start, v_period_end, v_limit
  FROM public.subscriptions s
  JOIN public.plans p ON s.plan_id = p.id
  WHERE s.user_id = p_user_id
    AND s.status IN ('active', 'trialing')
  ORDER BY s.created_at DESC
  LIMIT 1;

  -- No subscription = use free plan limits
  IF v_plan_slug IS NULL THEN
    v_plan_slug := 'free';
    v_period_start := date_trunc('month', CURRENT_DATE)::DATE;
    v_period_end := (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month')::DATE;
    SELECT
      CASE p_credit_type
        WHEN 'analysis' THEN p.analysis_credits_monthly
        WHEN 'report' THEN p.report_credits_monthly
        ELSE -1
      END
    INTO v_limit
    FROM public.plans p WHERE p.slug = 'free';
  END IF;

  -- Unlimited plan (-1)
  IF v_limit = -1 THEN
    -- Still record the transaction for auditing
    INSERT INTO public.credit_transactions (user_id, workspace_id, credit_type, amount, balance_after, description, reference_id)
    VALUES (p_user_id, p_workspace_id, p_credit_type, -p_amount, -1, p_description, p_reference_id);
    RETURN true;
  END IF;

  -- Ensure usage record exists for this period
  INSERT INTO public.usage_records (user_id, workspace_id, period_start, period_end)
  VALUES (p_user_id, p_workspace_id, v_period_start, v_period_end)
  ON CONFLICT (user_id, period_start) DO NOTHING;

  -- Get current usage
  SELECT
    CASE p_credit_type
      WHEN 'analysis' THEN ur.analysis_credits_used
      WHEN 'report' THEN ur.report_credits_used
      ELSE 0
    END
  INTO v_used
  FROM public.usage_records ur
  WHERE ur.user_id = p_user_id AND ur.period_start = v_period_start;

  v_used := COALESCE(v_used, 0);

  -- Check if enough credits remain
  IF (v_used + p_amount) > v_limit THEN
    RETURN false;
  END IF;

  -- Consume the credits
  UPDATE public.usage_records
  SET
    analysis_credits_used = CASE WHEN p_credit_type = 'analysis' THEN analysis_credits_used + p_amount ELSE analysis_credits_used END,
    report_credits_used = CASE WHEN p_credit_type = 'report' THEN report_credits_used + p_amount ELSE report_credits_used END,
    feed_fetches_count = CASE WHEN p_credit_type = 'feed_fetch' THEN feed_fetches_count + p_amount ELSE feed_fetches_count END
  WHERE user_id = p_user_id AND period_start = v_period_start;

  v_balance := v_limit - v_used - p_amount;

  -- Record transaction
  INSERT INTO public.credit_transactions (user_id, workspace_id, credit_type, amount, balance_after, description, reference_id)
  VALUES (p_user_id, p_workspace_id, p_credit_type, -p_amount, v_balance, p_description, p_reference_id);

  RETURN true;
END;
$$;

-- ============================================================================
-- RPC: Get credit balance for a specific type
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_credit_balance(
  p_user_id UUID,
  p_credit_type TEXT
)
RETURNS TABLE (
  credit_limit INT,
  credits_used INT,
  credits_remaining INT,
  plan_slug TEXT
)
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  WITH active_plan AS (
    SELECT p.slug, s.current_period_start::DATE AS period_start,
      CASE p_credit_type
        WHEN 'analysis' THEN p.analysis_credits_monthly
        WHEN 'report' THEN p.report_credits_monthly
        ELSE -1
      END AS credit_limit
    FROM public.subscriptions s
    JOIN public.plans p ON s.plan_id = p.id
    WHERE s.user_id = p_user_id AND s.status IN ('active', 'trialing')
    ORDER BY s.created_at DESC
    LIMIT 1
  ),
  fallback_plan AS (
    SELECT 'free'::TEXT AS slug,
      date_trunc('month', CURRENT_DATE)::DATE AS period_start,
      CASE p_credit_type
        WHEN 'analysis' THEN p.analysis_credits_monthly
        WHEN 'report' THEN p.report_credits_monthly
        ELSE -1
      END AS credit_limit
    FROM public.plans p WHERE p.slug = 'free'
  ),
  effective_plan AS (
    SELECT * FROM active_plan
    UNION ALL
    SELECT * FROM fallback_plan WHERE NOT EXISTS (SELECT 1 FROM active_plan)
    LIMIT 1
  ),
  current_usage AS (
    SELECT
      CASE p_credit_type
        WHEN 'analysis' THEN COALESCE(ur.analysis_credits_used, 0)
        WHEN 'report' THEN COALESCE(ur.report_credits_used, 0)
        ELSE 0
      END AS used
    FROM effective_plan ep
    LEFT JOIN public.usage_records ur ON ur.user_id = p_user_id AND ur.period_start = ep.period_start
  )
  SELECT
    ep.credit_limit,
    COALESCE(cu.used, 0) AS credits_used,
    CASE WHEN ep.credit_limit = -1 THEN -1
         ELSE GREATEST(ep.credit_limit - COALESCE(cu.used, 0), 0)
    END AS credits_remaining,
    ep.slug AS plan_slug
  FROM effective_plan ep
  CROSS JOIN current_usage cu;
$$;

-- ============================================================================
-- RPC: Provision free plan subscription for new users
-- Called from auth hook or on first workspace creation
-- ============================================================================
CREATE OR REPLACE FUNCTION public.provision_free_subscription(p_user_id UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
AS $$
DECLARE
  v_free_plan_id UUID;
  v_sub_id UUID;
BEGIN
  -- Check if user already has an active subscription
  SELECT id INTO v_sub_id
  FROM public.subscriptions
  WHERE user_id = p_user_id AND status IN ('active', 'trialing')
  LIMIT 1;

  IF v_sub_id IS NOT NULL THEN
    RETURN v_sub_id;
  END IF;

  -- Get free plan ID
  SELECT id INTO v_free_plan_id FROM public.plans WHERE slug = 'free' LIMIT 1;

  IF v_free_plan_id IS NULL THEN
    RAISE EXCEPTION 'Free plan not found';
  END IF;

  -- Create subscription
  INSERT INTO public.subscriptions (user_id, plan_id, status, current_period_start, current_period_end)
  VALUES (
    p_user_id,
    v_free_plan_id,
    'active',
    date_trunc('month', now()),
    date_trunc('month', now()) + INTERVAL '1 month'
  )
  RETURNING id INTO v_sub_id;

  -- Create initial usage record
  INSERT INTO public.usage_records (user_id, period_start, period_end)
  VALUES (
    p_user_id,
    date_trunc('month', CURRENT_DATE)::DATE,
    (date_trunc('month', CURRENT_DATE) + INTERVAL '1 month')::DATE
  )
  ON CONFLICT (user_id, period_start) DO NOTHING;

  RETURN v_sub_id;
END;
$$;

-- ============================================================================
-- RPC: Check feature access (boolean feature flags)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.check_feature_access(
  p_user_id UUID,
  p_feature TEXT
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
AS $$
  SELECT COALESCE(
    (SELECT
      CASE p_feature
        WHEN 'feed_discovery' THEN p.has_feed_discovery
        WHEN 'opml_import' THEN p.has_opml_import
        WHEN 'outbound_feeds' THEN p.has_outbound_feeds
        WHEN 'ai_chat' THEN p.has_ai_chat
        WHEN 'api_access' THEN p.has_api_access
        WHEN 'custom_branding' THEN p.has_custom_branding
        ELSE false
      END
    FROM public.subscriptions s
    JOIN public.plans p ON s.plan_id = p.id
    WHERE s.user_id = p_user_id AND s.status IN ('active', 'trialing')
    ORDER BY s.created_at DESC
    LIMIT 1),
    false
  );
$$;

-- ============================================================================
-- RPC: Check feed/signal limit
-- Returns true if user can add more of the given resource type
-- ============================================================================
CREATE OR REPLACE FUNCTION public.check_resource_limit(
  p_user_id UUID,
  p_resource_type TEXT,
  p_workspace_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER
AS $$
DECLARE
  v_limit INT;
  v_current_count INT;
BEGIN
  -- Get the limit from the user's plan
  SELECT
    CASE p_resource_type
      WHEN 'feeds' THEN p.max_feeds
      WHEN 'signals' THEN p.max_signals
      WHEN 'workspaces' THEN p.max_workspaces
      ELSE -1
    END
  INTO v_limit
  FROM public.subscriptions s
  JOIN public.plans p ON s.plan_id = p.id
  WHERE s.user_id = p_user_id AND s.status IN ('active', 'trialing')
  ORDER BY s.created_at DESC
  LIMIT 1;

  -- Default to free plan if no subscription
  IF v_limit IS NULL THEN
    SELECT
      CASE p_resource_type
        WHEN 'feeds' THEN p.max_feeds
        WHEN 'signals' THEN p.max_signals
        WHEN 'workspaces' THEN p.max_workspaces
        ELSE -1
      END
    INTO v_limit
    FROM public.plans p WHERE p.slug = 'free';
  END IF;

  -- Unlimited
  IF v_limit = -1 THEN
    RETURN true;
  END IF;

  -- Count current resources
  IF p_resource_type = 'feeds' THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.signal_feeds sf
    WHERE sf.workspace_id = COALESCE(p_workspace_id, sf.workspace_id)
      AND sf.is_active = true
      AND EXISTS (
        SELECT 1 FROM public.workspace_members wm
        WHERE wm.workspace_id = sf.workspace_id AND wm.user_id = p_user_id
      );
  ELSIF p_resource_type = 'signals' THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.signals sig
    WHERE sig.workspace_id = COALESCE(p_workspace_id, sig.workspace_id)
      AND EXISTS (
        SELECT 1 FROM public.workspace_members wm
        WHERE wm.workspace_id = sig.workspace_id AND wm.user_id = p_user_id
      );
  ELSIF p_resource_type = 'workspaces' THEN
    SELECT COUNT(*) INTO v_current_count
    FROM public.workspaces w
    WHERE w.owner_id = p_user_id AND w.is_active = true;
  ELSE
    RETURN true;
  END IF;

  RETURN v_current_count < v_limit;
END;
$$;
