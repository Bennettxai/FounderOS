-- ============================================================================
-- CINTEL: Simplify Plans to Free / Operator / Analyst + PAYG
-- Deactivate old tiers (Starter, Pro, Business, Enterprise)
-- Add new branded plans (Operator, Analyst)
-- Scrape frequency: Free=12h, Operator=6h, Analyst=1h (later updated by 20260217180000)
-- ============================================================================

-- 1. Deactivate old plans (keep in DB for existing subscribers)
UPDATE public.plans SET is_active = false WHERE slug IN ('starter', 'pro', 'business', 'enterprise');

-- 2. Update Free plan limits
UPDATE public.plans
SET
  max_feeds = 10,
  max_signals = 5,
  analysis_credits_monthly = 50,
  report_credits_monthly = 2,
  max_workspaces = 1,
  max_members_per_workspace = 1,
  has_feed_discovery = false,
  has_opml_import = false,
  has_outbound_feeds = false,
  has_ai_chat = false,
  has_api_access = false,
  has_custom_branding = false,
  min_refresh_interval = '12h',
  sort_order = 0
WHERE slug = 'free';

-- 3. Insert Operator plan ($49/mo)
INSERT INTO public.plans (
  name, slug, price_monthly_cents, price_yearly_cents,
  max_feeds, max_signals, analysis_credits_monthly, report_credits_monthly,
  max_workspaces, max_members_per_workspace,
  has_feed_discovery, has_opml_import, has_outbound_feeds, has_ai_chat, has_api_access, has_custom_branding,
  min_refresh_interval, sort_order, is_active
)
VALUES (
  'Operator', 'operator', 4900, 47000,
  200, 100, 3000, 60,
  1, 5,
  true, true, true, true, false, false,
  '6h', 1, true
)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  price_monthly_cents = EXCLUDED.price_monthly_cents,
  price_yearly_cents = EXCLUDED.price_yearly_cents,
  max_feeds = EXCLUDED.max_feeds,
  max_signals = EXCLUDED.max_signals,
  analysis_credits_monthly = EXCLUDED.analysis_credits_monthly,
  report_credits_monthly = EXCLUDED.report_credits_monthly,
  max_workspaces = EXCLUDED.max_workspaces,
  max_members_per_workspace = EXCLUDED.max_members_per_workspace,
  has_feed_discovery = EXCLUDED.has_feed_discovery,
  has_opml_import = EXCLUDED.has_opml_import,
  has_outbound_feeds = EXCLUDED.has_outbound_feeds,
  has_ai_chat = EXCLUDED.has_ai_chat,
  has_api_access = EXCLUDED.has_api_access,
  has_custom_branding = EXCLUDED.has_custom_branding,
  min_refresh_interval = EXCLUDED.min_refresh_interval,
  sort_order = EXCLUDED.sort_order,
  is_active = EXCLUDED.is_active;

-- 4. Insert Analyst plan ($169/mo)
INSERT INTO public.plans (
  name, slug, price_monthly_cents, price_yearly_cents,
  max_feeds, max_signals, analysis_credits_monthly, report_credits_monthly,
  max_workspaces, max_members_per_workspace,
  has_feed_discovery, has_opml_import, has_outbound_feeds, has_ai_chat, has_api_access, has_custom_branding,
  min_refresh_interval, sort_order, is_active
)
VALUES (
  'Analyst', 'analyst', 16900, 162000,
  1000, 500, 20000, 200,
  3, 10,
  true, true, true, true, true, true,
  '1h', 2, true
)
ON CONFLICT (slug) DO UPDATE SET
  name = EXCLUDED.name,
  price_monthly_cents = EXCLUDED.price_monthly_cents,
  price_yearly_cents = EXCLUDED.price_yearly_cents,
  max_feeds = EXCLUDED.max_feeds,
  max_signals = EXCLUDED.max_signals,
  analysis_credits_monthly = EXCLUDED.analysis_credits_monthly,
  report_credits_monthly = EXCLUDED.report_credits_monthly,
  max_workspaces = EXCLUDED.max_workspaces,
  max_members_per_workspace = EXCLUDED.max_members_per_workspace,
  has_feed_discovery = EXCLUDED.has_feed_discovery,
  has_opml_import = EXCLUDED.has_opml_import,
  has_outbound_feeds = EXCLUDED.has_outbound_feeds,
  has_ai_chat = EXCLUDED.has_ai_chat,
  has_api_access = EXCLUDED.has_api_access,
  has_custom_branding = EXCLUDED.has_custom_branding,
  min_refresh_interval = EXCLUDED.min_refresh_interval,
  sort_order = EXCLUDED.sort_order,
  is_active = EXCLUDED.is_active;
