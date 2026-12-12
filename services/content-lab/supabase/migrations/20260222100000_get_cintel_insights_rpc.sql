-- Migration: get_cintel_insights RPC
-- Returns aggregated workspace data for the intelligence dashboard.
-- Used by the NestJS backend to provide workspace-level insights.

CREATE OR REPLACE FUNCTION get_cintel_insights(p_workspace_id UUID)
RETURNS TABLE (
  total_posts          BIGINT,
  total_creators       BIGINT,
  total_views          BIGINT,
  total_likes          BIGINT,
  total_comments       BIGINT,
  total_shares         BIGINT,
  avg_viral_score      NUMERIC,
  avg_engagement_rate  NUMERIC,
  top_platform         TEXT,
  posts_last_7_days    BIGINT,
  posts_last_30_days   BIGINT,
  trending_hashtags    TEXT[],
  computed_at          TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_top_platform TEXT;
  v_trending_hashtags TEXT[];
BEGIN
  -- Find the platform with the most posts
  SELECT platform INTO v_top_platform
  FROM posts
  WHERE workspace_id = p_workspace_id
  GROUP BY platform
  ORDER BY COUNT(*) DESC
  LIMIT 1;

  -- Extract top hashtags from recent posts (last 30 days)
  SELECT ARRAY(
    SELECT hashtag
    FROM (
      SELECT UNNEST(hashtags) AS hashtag
      FROM posts
      WHERE workspace_id = p_workspace_id
        AND created_at >= NOW() - INTERVAL '30 days'
    ) ht
    GROUP BY hashtag
    ORDER BY COUNT(*) DESC
    LIMIT 10
  ) INTO v_trending_hashtags;

  RETURN QUERY
  SELECT
    COUNT(p.id)                                         AS total_posts,
    COUNT(DISTINCT p.creator_id)                        AS total_creators,
    COALESCE(SUM(p.views), 0)::BIGINT                  AS total_views,
    COALESCE(SUM(p.likes), 0)::BIGINT                  AS total_likes,
    COALESCE(SUM(p.comments), 0)::BIGINT               AS total_comments,
    COALESCE(SUM(p.shares), 0)::BIGINT                 AS total_shares,
    COALESCE(AVG(p.viral_score), 0)::NUMERIC(5,2)      AS avg_viral_score,
    COALESCE(AVG(p.engagement_rate), 0)::NUMERIC(8,4)  AS avg_engagement_rate,
    v_top_platform                                      AS top_platform,
    COUNT(CASE WHEN p.created_at >= NOW() - INTERVAL '7 days'  THEN 1 END) AS posts_last_7_days,
    COUNT(CASE WHEN p.created_at >= NOW() - INTERVAL '30 days' THEN 1 END) AS posts_last_30_days,
    v_trending_hashtags                                 AS trending_hashtags,
    NOW()                                               AS computed_at
  FROM posts p
  WHERE p.workspace_id = p_workspace_id;
END;
$$;

-- Grant execute to service role (backend uses service role key)
REVOKE ALL ON FUNCTION get_cintel_insights(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_cintel_insights(UUID) TO service_role;

COMMENT ON FUNCTION get_cintel_insights(UUID) IS
  'Aggregated workspace intelligence data — posts, engagement, platform breakdown, trending hashtags.';
