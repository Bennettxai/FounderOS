-- ============================================================================
-- CINTEL: Update Refresh Frequencies
-- Free: 12h → 24h (makes paid tiers feel dramatically more valuable)
-- Operator: 6h → 1h (the "oh shit" upgrade moment)
-- Analyst: 1h → 15m (displayed as "Live" in the UI)
-- ============================================================================

-- Free: slow down to 24h — creates urgency to upgrade
UPDATE public.plans
SET min_refresh_interval = '24h'
WHERE slug = 'free';

-- Operator: upgrade to 1h — massive value jump from Free
UPDATE public.plans
SET min_refresh_interval = '1h'
WHERE slug = 'operator';

-- Analyst: near-real-time at 15m — displayed as "Live" in the UI
UPDATE public.plans
SET min_refresh_interval = '15m'
WHERE slug = 'analyst';
