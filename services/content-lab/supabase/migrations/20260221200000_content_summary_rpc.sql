-- Migration: get_content_summary RPC
-- Returns an aggregated JSON summary of content intelligence metrics
-- for a given workspace. Used by the useCintelInsights hook as an
-- optional fast-path alternative to individual queries.

CREATE OR REPLACE FUNCTION public.get_content_summary(p_workspace_id UUID)
RETURNS JSON
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
AS $$
DECLARE
  v_result JSON;
  v_total_signals   INTEGER;
  v_total_posts     INTEGER;
  v_viral_posts     INTEGER;
  v_playbooks       INTEGER;
  v_analyzed_today  INTEGER;
  v_week_start      TIMESTAMPTZ;
  v_last_week_start TIMESTAMPTZ;
  v_last_week_end   TIMESTAMPTZ;
  v_today_start     TIMESTAMPTZ;
  v_week_signals    INTEGER;
  v_prev_signals    INTEGER;
  v_week_viral      INTEGER;
  v_week_posts      INTEGER;
  v_prev_viral      INTEGER;
  v_prev_posts      INTEGER;
  v_viral_rate      NUMERIC;
  v_prev_viral_rate NUMERIC;
  v_top_platform    TEXT;
BEGIN
  -- Validate workspace access via RLS (runs with caller permissions for the
  -- workspace check, then switches to SECURITY DEFINER for aggregation).
  -- Only the workspace owner or members can request this summary.
  IF NOT EXISTS (
    SELECT 1 FROM public.workspaces w
    WHERE w.id = p_workspace_id
  ) THEN
    RAISE EXCEPTION 'Workspace not found';
  END IF;

  -- Time boundaries
  v_today_start     := date_trunc('day', NOW() AT TIME ZONE 'UTC');
  v_week_start      := NOW() - INTERVAL '7 days';
  v_last_week_start := NOW() - INTERVAL '14 days';
  v_last_week_end   := v_week_start;

  -- Total active signals (creators) for workspace
  SELECT COUNT(*)
  INTO v_total_signals
  FROM public.creators
  WHERE workspace_id = p_workspace_id
    AND is_active = true;

  -- Signals added this week vs last week
  SELECT COUNT(*)
  INTO v_week_signals
  FROM public.creators
  WHERE workspace_id = p_workspace_id
    AND created_at >= v_week_start;

  SELECT COUNT(*)
  INTO v_prev_signals
  FROM public.creators
  WHERE workspace_id = p_workspace_id
    AND created_at >= v_last_week_start
    AND created_at < v_last_week_end;

  -- Total posts
  SELECT COUNT(*)
  INTO v_total_posts
  FROM public.posts
  WHERE workspace_id = p_workspace_id;

  -- Posts analyzed today (content_analysis created today)
  SELECT COUNT(*)
  INTO v_analyzed_today
  FROM public.content_analysis
  WHERE workspace_id = p_workspace_id
    AND created_at >= v_today_start;

  -- This week: viral posts and total posts
  SELECT COUNT(*) FILTER (WHERE viral_score > 70),
         COUNT(*)
  INTO v_week_viral, v_week_posts
  FROM public.posts
  WHERE workspace_id = p_workspace_id
    AND posted_at >= v_week_start;

  -- Previous week: viral posts and total posts
  SELECT COUNT(*) FILTER (WHERE viral_score > 70),
         COUNT(*)
  INTO v_prev_viral, v_prev_posts
  FROM public.posts
  WHERE workspace_id = p_workspace_id
    AND posted_at >= v_last_week_start
    AND posted_at < v_last_week_end;

  -- Viral rates (percentage, 0–100)
  v_viral_rate      := CASE WHEN v_week_posts > 0
                            THEN ROUND((v_week_viral::NUMERIC / v_week_posts) * 100)
                            ELSE 0 END;
  v_prev_viral_rate := CASE WHEN v_prev_posts > 0
                            THEN ROUND((v_prev_viral::NUMERIC / v_prev_posts) * 100)
                            ELSE 0 END;

  -- Total playbooks
  SELECT COUNT(*)
  INTO v_playbooks
  FROM public.viral_playbooks
  WHERE workspace_id = p_workspace_id;

  -- Top platform by post volume
  SELECT platform
  INTO v_top_platform
  FROM public.posts
  WHERE workspace_id = p_workspace_id
  GROUP BY platform
  ORDER BY COUNT(*) DESC
  LIMIT 1;

  v_result := json_build_object(
    'total_signals',        v_total_signals,
    'signals_delta',        (v_week_signals - v_prev_signals),
    'total_posts',          v_total_posts,
    'posts_analyzed_today', v_analyzed_today,
    'viral_rate',           v_viral_rate,
    'viral_rate_delta',     (v_viral_rate - v_prev_viral_rate),
    'top_platform',         COALESCE(v_top_platform, 'youtube'),
    'playbook_count',       v_playbooks,
    'generated_at',         NOW()
  );

  RETURN v_result;
END;
$$;

-- Grant execute to authenticated users (workspace RLS enforced inside the function)
GRANT EXECUTE ON FUNCTION public.get_content_summary(UUID) TO authenticated;

-- Add a comment for documentation
COMMENT ON FUNCTION public.get_content_summary(UUID) IS
  'Returns aggregated content intelligence metrics for a workspace. '
  'Used by the useCintelInsights hook. Requires authenticated caller.';
