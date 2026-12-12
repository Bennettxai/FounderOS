-- ============================================================================
-- CINTEL Security Advisor Fixes — Part 2
-- Adds SET search_path = '' to all remaining functions
-- ============================================================================

-- ============================================================================
-- 1. content_intelligence functions (20260211000100)
-- ============================================================================

-- 1a. calculate_post_performance_score (IMMUTABLE)
CREATE OR REPLACE FUNCTION public.calculate_post_performance_score(
  p_views INT,
  p_likes INT,
  p_comments INT,
  p_shares INT,
  p_saves INT,
  p_viral_score INT
) RETURNS DECIMAL(10,2) AS $$
DECLARE
  engagement_weighted DECIMAL;
  reach_estimate DECIMAL;
  score DECIMAL;
BEGIN
  IF p_views = 0 OR p_viral_score = 0 THEN
    RETURN 0;
  END IF;

  engagement_weighted := (
    COALESCE(p_likes, 0) * 1.0 +
    COALESCE(p_comments, 0) * 3.0 +
    COALESCE(p_shares, 0) * 5.0 +
    COALESCE(p_saves, 0) * 2.0
  );

  reach_estimate := LEAST(ln(GREATEST(p_views, 1)) / ln(10000000), 1.0);

  score := engagement_weighted * (p_viral_score / 100.0) * (0.3 + reach_estimate * 0.7);

  RETURN ROUND(score, 2);
END;
$$ LANGUAGE plpgsql IMMUTABLE
SET search_path = '';

-- 1b. fn_update_performance_score (trigger)
CREATE OR REPLACE FUNCTION public.fn_update_performance_score()
RETURNS TRIGGER AS $$
BEGIN
  NEW.performance_score := public.calculate_post_performance_score(
    COALESCE(NEW.views, 0),
    COALESCE(NEW.likes, 0),
    COALESCE(NEW.comments, 0),
    COALESCE(NEW.shares, 0),
    COALESCE(NEW.saves, 0),
    COALESCE(NEW.viral_score, 0)
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql
SET search_path = '';

-- 1c. get_best_posts_for_creator (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.get_best_posts_for_creator(
  p_creator_id UUID,
  p_limit INT DEFAULT 20,
  p_platform TEXT DEFAULT NULL,
  p_content_type TEXT DEFAULT NULL
)
RETURNS TABLE (
  post_id UUID,
  platform TEXT,
  post_url TEXT,
  caption TEXT,
  views INT,
  likes INT,
  comments INT,
  shares INT,
  saves INT,
  viral_score INT,
  performance_score DECIMAL,
  content_type_classification TEXT,
  framework_type TEXT,
  posted_at TIMESTAMPTZ,
  rank BIGINT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id AS post_id,
    p.platform::TEXT,
    p.post_url,
    LEFT(p.caption, 300) AS caption,
    COALESCE(p.views, 0) AS views,
    COALESCE(p.likes, 0) AS likes,
    COALESCE(p.comments, 0) AS comments,
    COALESCE(p.shares, 0) AS shares,
    COALESCE(p.saves, 0) AS saves,
    COALESCE(p.viral_score, 0) AS viral_score,
    COALESCE(p.performance_score, 0) AS performance_score,
    ca.content_type_classification,
    ca.framework->>'type' AS framework_type,
    p.posted_at,
    ROW_NUMBER() OVER (ORDER BY p.performance_score DESC NULLS LAST) AS rank
  FROM public.posts p
  LEFT JOIN public.content_analysis ca ON ca.post_id = p.id
  WHERE p.creator_id = p_creator_id
    AND (p_platform IS NULL OR p.platform::TEXT = p_platform)
    AND (p_content_type IS NULL OR ca.content_type_classification = p_content_type)
  ORDER BY p.performance_score DESC NULLS LAST
  LIMIT p_limit;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 1d. get_best_posts_global (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.get_best_posts_global(
  p_limit INT DEFAULT 50,
  p_platform TEXT DEFAULT NULL,
  p_hours_back INT DEFAULT NULL
)
RETURNS TABLE (
  post_id UUID,
  platform TEXT,
  post_url TEXT,
  caption TEXT,
  creator_id UUID,
  creator_name TEXT,
  creator_handle TEXT,
  views INT,
  likes INT,
  comments INT,
  shares INT,
  viral_score INT,
  performance_score DECIMAL,
  content_type_classification TEXT,
  framework_type TEXT,
  posted_at TIMESTAMPTZ,
  rank BIGINT
) AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id AS post_id,
    p.platform::TEXT,
    p.post_url,
    LEFT(p.caption, 300) AS caption,
    p.creator_id,
    c.name AS creator_name,
    c.handle AS creator_handle,
    COALESCE(p.views, 0) AS views,
    COALESCE(p.likes, 0) AS likes,
    COALESCE(p.comments, 0) AS comments,
    COALESCE(p.shares, 0) AS shares,
    COALESCE(p.viral_score, 0) AS viral_score,
    COALESCE(p.performance_score, 0) AS performance_score,
    ca.content_type_classification,
    ca.framework->>'type' AS framework_type,
    p.posted_at,
    ROW_NUMBER() OVER (ORDER BY p.performance_score DESC NULLS LAST) AS rank
  FROM public.posts p
  JOIN public.creators c ON c.id = p.creator_id
  LEFT JOIN public.content_analysis ca ON ca.post_id = p.id
  WHERE (p_platform IS NULL OR p.platform::TEXT = p_platform)
    AND (p_hours_back IS NULL OR p.created_at > now() - (p_hours_back || ' hours')::INTERVAL)
  ORDER BY p.performance_score DESC NULLS LAST
  LIMIT p_limit;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 1e. get_creator_platform_rankings (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.get_creator_platform_rankings(
  p_creator_id UUID
)
RETURNS TABLE (
  platform TEXT,
  total_posts BIGINT,
  avg_performance_score DECIMAL,
  avg_viral_score DECIMAL,
  best_post_id UUID,
  best_post_score DECIMAL,
  best_post_caption TEXT
) AS $$
BEGIN
  RETURN QUERY
  WITH platform_stats AS (
    SELECT
      p.platform::TEXT AS plat,
      count(*) AS post_count,
      ROUND(avg(p.performance_score)::DECIMAL, 2) AS avg_perf,
      ROUND(avg(p.viral_score)::DECIMAL, 2) AS avg_viral
    FROM public.posts p
    WHERE p.creator_id = p_creator_id
    GROUP BY p.platform
  ),
  best_per_platform AS (
    SELECT DISTINCT ON (p.platform)
      p.platform::TEXT AS plat,
      p.id AS best_id,
      p.performance_score AS best_score,
      LEFT(p.caption, 200) AS best_caption
    FROM public.posts p
    WHERE p.creator_id = p_creator_id
    ORDER BY p.platform, p.performance_score DESC NULLS LAST
  )
  SELECT
    ps.plat AS platform,
    ps.post_count AS total_posts,
    ps.avg_perf AS avg_performance_score,
    ps.avg_viral AS avg_viral_score,
    bp.best_id AS best_post_id,
    bp.best_score AS best_post_score,
    bp.best_caption AS best_post_caption
  FROM platform_stats ps
  LEFT JOIN best_per_platform bp ON bp.plat = ps.plat
  ORDER BY ps.avg_perf DESC;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- ============================================================================
-- 2. pipeline_extensions functions (20260211000200)
-- ============================================================================

-- 2a. fn_trigger_initial_scrape (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.fn_trigger_initial_scrape()
RETURNS TRIGGER AS $$
BEGIN
  PERFORM net.http_post(
    url := current_setting('app.settings.supabase_url') || '/functions/v1/scrape-trigger',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object(
      'signal_id', NEW.signal_id,
      'mode', 'initial',
      'limit_per_creator', 25
    )
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- 2b. fn_check_content_drop_threshold (SECURITY DEFINER)
CREATE OR REPLACE FUNCTION public.fn_check_content_drop_threshold()
RETURNS TRIGGER AS $$
DECLARE
  recent_analyzed INT;
  drop_exists BOOLEAN;
BEGIN
  IF NEW.status != 'completed' OR OLD.status = 'completed' THEN
    RETURN NEW;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtext('content_drop_threshold')) THEN
    RETURN NEW;
  END IF;

  SELECT count(*) INTO recent_analyzed
  FROM public.analysis_queue
  WHERE status = 'completed'
    AND completed_at > now() - INTERVAL '4 hours';

  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'content_drops' AND table_schema = 'public') THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.content_drops WHERE drop_date = CURRENT_DATE)' INTO drop_exists;
  ELSE
    drop_exists := false;
  END IF;

  IF recent_analyzed >= 50 AND NOT drop_exists THEN
    PERFORM net.http_post(
      url := current_setting('app.settings.supabase_url') || '/functions/v1/generate-content-drop',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || current_setting('app.settings.service_role_key'),
        'Content-Type', 'application/json'
      ),
      body := jsonb_build_object('hours_back', 4, 'trigger', 'threshold')
    );
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- ============================================================================
-- 3. user_profiles trigger (20260211000300)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.update_user_profile_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ============================================================================
-- 4. claim_analysis_queue_items (20260215000006)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.claim_analysis_queue_items(p_batch_size INT DEFAULT 5)
RETURNS SETOF public.analysis_queue AS $$
BEGIN
  RETURN QUERY
  UPDATE public.analysis_queue
  SET status = 'processing', processing_started_at = now(), attempts = attempts + 1
  WHERE id IN (
    SELECT id FROM public.analysis_queue
    WHERE status = 'pending' AND attempts < max_attempts AND queued_at <= now()
    ORDER BY priority DESC, queued_at ASC
    LIMIT p_batch_size
    FOR UPDATE SKIP LOCKED
  )
  RETURNING *;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '';

-- ============================================================================
-- 5. billing functions (20260216040001)
-- ============================================================================

-- 5a. get_user_subscription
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
SET search_path = ''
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

-- 5b. get_current_usage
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
SET search_path = ''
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

-- 5c. check_and_consume_credit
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
SET search_path = ''
AS $$
DECLARE
  v_plan_slug TEXT;
  v_limit INT;
  v_used INT;
  v_period_start DATE;
  v_period_end DATE;
  v_balance INT;
BEGIN
  SELECT p.slug, s.current_period_start::DATE, s.current_period_end::DATE,
    CASE p_credit_type
      WHEN 'analysis' THEN p.analysis_credits_monthly
      WHEN 'report' THEN p.report_credits_monthly
      ELSE -1
    END
  INTO v_plan_slug, v_period_start, v_period_end, v_limit
  FROM public.subscriptions s
  JOIN public.plans p ON s.plan_id = p.id
  WHERE s.user_id = p_user_id
    AND s.status IN ('active', 'trialing')
  ORDER BY s.created_at DESC
  LIMIT 1;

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

  IF v_limit = -1 THEN
    INSERT INTO public.credit_transactions (user_id, workspace_id, credit_type, amount, balance_after, description, reference_id)
    VALUES (p_user_id, p_workspace_id, p_credit_type, -p_amount, -1, p_description, p_reference_id);
    RETURN true;
  END IF;

  INSERT INTO public.usage_records (user_id, workspace_id, period_start, period_end)
  VALUES (p_user_id, p_workspace_id, v_period_start, v_period_end)
  ON CONFLICT (user_id, period_start) DO NOTHING;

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

  IF (v_used + p_amount) > v_limit THEN
    RETURN false;
  END IF;

  UPDATE public.usage_records
  SET
    analysis_credits_used = CASE WHEN p_credit_type = 'analysis' THEN analysis_credits_used + p_amount ELSE analysis_credits_used END,
    report_credits_used = CASE WHEN p_credit_type = 'report' THEN report_credits_used + p_amount ELSE report_credits_used END,
    feed_fetches_count = CASE WHEN p_credit_type = 'feed_fetch' THEN feed_fetches_count + p_amount ELSE feed_fetches_count END
  WHERE user_id = p_user_id AND period_start = v_period_start;

  v_balance := v_limit - v_used - p_amount;

  INSERT INTO public.credit_transactions (user_id, workspace_id, credit_type, amount, balance_after, description, reference_id)
  VALUES (p_user_id, p_workspace_id, p_credit_type, -p_amount, v_balance, p_description, p_reference_id);

  RETURN true;
END;
$$;

-- 5d. get_credit_balance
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
SET search_path = ''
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

-- 5e. provision_free_subscription
CREATE OR REPLACE FUNCTION public.provision_free_subscription(p_user_id UUID)
RETURNS UUID
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_free_plan_id UUID;
  v_sub_id UUID;
BEGIN
  SELECT id INTO v_sub_id
  FROM public.subscriptions
  WHERE user_id = p_user_id AND status IN ('active', 'trialing')
  LIMIT 1;

  IF v_sub_id IS NOT NULL THEN
    RETURN v_sub_id;
  END IF;

  SELECT id INTO v_free_plan_id FROM public.plans WHERE slug = 'free' LIMIT 1;

  IF v_free_plan_id IS NULL THEN
    RAISE EXCEPTION 'Free plan not found';
  END IF;

  INSERT INTO public.subscriptions (user_id, plan_id, status, current_period_start, current_period_end)
  VALUES (
    p_user_id,
    v_free_plan_id,
    'active',
    date_trunc('month', now()),
    date_trunc('month', now()) + INTERVAL '1 month'
  )
  RETURNING id INTO v_sub_id;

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

-- 5f. check_feature_access
CREATE OR REPLACE FUNCTION public.check_feature_access(
  p_user_id UUID,
  p_feature TEXT
)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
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

-- 5g. check_resource_limit
CREATE OR REPLACE FUNCTION public.check_resource_limit(
  p_user_id UUID,
  p_resource_type TEXT,
  p_workspace_id UUID DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_limit INT;
  v_current_count INT;
BEGIN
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

  IF v_limit = -1 THEN
    RETURN true;
  END IF;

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
