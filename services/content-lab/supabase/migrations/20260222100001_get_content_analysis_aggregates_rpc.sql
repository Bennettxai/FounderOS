-- Migration: get_content_analysis_aggregates RPC
-- Returns content analysis statistics for a workspace over a time range.
-- Used by the NestJS backend for the analytics dashboard.

CREATE OR REPLACE FUNCTION get_content_analysis_aggregates(
  p_workspace_id UUID,
  p_time_range   TEXT DEFAULT '30d'
)
RETURNS TABLE (
  analysis_stage          INT,
  total_analyzed          BIGINT,
  avg_sentiment           NUMERIC,
  positive_sentiment_pct  NUMERIC,
  negative_sentiment_pct  NUMERIC,
  neutral_sentiment_pct   NUMERIC,
  top_topics              TEXT[],
  top_frameworks          TEXT[],
  top_hooks               TEXT[],
  avg_virality_prediction NUMERIC,
  high_virality_count     BIGINT,
  computed_at             TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_interval INTERVAL;
BEGIN
  -- Parse time range
  v_interval := CASE p_time_range
    WHEN '7d'  THEN INTERVAL '7 days'
    WHEN '14d' THEN INTERVAL '14 days'
    WHEN '30d' THEN INTERVAL '30 days'
    WHEN '90d' THEN INTERVAL '90 days'
    ELSE INTERVAL '30 days'
  END;

  RETURN QUERY
  SELECT
    ca.analysis_stage::INT,
    COUNT(ca.id)::BIGINT                              AS total_analyzed,
    COALESCE(AVG(ca.audience_sentiment), 0)::NUMERIC(5,3)  AS avg_sentiment,
    -- Positive: sentiment > 0.2
    ROUND(
      100.0 * COUNT(CASE WHEN ca.audience_sentiment > 0.2  THEN 1 END)
            / NULLIF(COUNT(ca.id), 0),
      1
    )::NUMERIC                                        AS positive_sentiment_pct,
    -- Negative: sentiment < -0.2
    ROUND(
      100.0 * COUNT(CASE WHEN ca.audience_sentiment < -0.2 THEN 1 END)
            / NULLIF(COUNT(ca.id), 0),
      1
    )::NUMERIC                                        AS negative_sentiment_pct,
    -- Neutral: -0.2 to 0.2
    ROUND(
      100.0 * COUNT(CASE WHEN ca.audience_sentiment BETWEEN -0.2 AND 0.2 THEN 1 END)
            / NULLIF(COUNT(ca.id), 0),
      1
    )::NUMERIC                                        AS neutral_sentiment_pct,
    -- Top topics: most frequent across all posts in the time range
    ARRAY(
      SELECT topic
      FROM (
        SELECT UNNEST(ca2.topics) AS topic
        FROM content_analysis ca2
        JOIN posts p2 ON p2.id = ca2.post_id
        WHERE p2.workspace_id = p_workspace_id
          AND ca2.analysis_stage = ca.analysis_stage
          AND ca2.created_at >= NOW() - v_interval
          AND ca2.topics IS NOT NULL
      ) t
      GROUP BY topic
      ORDER BY COUNT(*) DESC
      LIMIT 5
    )                                                 AS top_topics,
    -- Top frameworks (Stage 2+ feature)
    ARRAY(
      SELECT fw
      FROM (
        SELECT UNNEST(ca3.frameworks) AS fw
        FROM content_analysis ca3
        JOIN posts p3 ON p3.id = ca3.post_id
        WHERE p3.workspace_id = p_workspace_id
          AND ca3.analysis_stage = ca.analysis_stage
          AND ca3.created_at >= NOW() - v_interval
          AND ca3.frameworks IS NOT NULL
      ) f
      GROUP BY fw
      ORDER BY COUNT(*) DESC
      LIMIT 5
    )                                                 AS top_frameworks,
    -- Top hooks (Stage 2+ feature)
    ARRAY(
      SELECT hook
      FROM (
        SELECT UNNEST(ca4.hooks) AS hook
        FROM content_analysis ca4
        JOIN posts p4 ON p4.id = ca4.post_id
        WHERE p4.workspace_id = p_workspace_id
          AND ca4.analysis_stage = ca.analysis_stage
          AND ca4.created_at >= NOW() - v_interval
          AND ca4.hooks IS NOT NULL
      ) h
      GROUP BY hook
      ORDER BY COUNT(*) DESC
      LIMIT 5
    )                                                 AS top_hooks,
    COALESCE(AVG(ca.virality_prediction), 0)::NUMERIC(5,2) AS avg_virality_prediction,
    COUNT(CASE WHEN ca.virality_prediction >= 70 THEN 1 END)::BIGINT AS high_virality_count,
    NOW()                                             AS computed_at
  FROM content_analysis ca
  JOIN posts p ON p.id = ca.post_id
  WHERE p.workspace_id = p_workspace_id
    AND ca.created_at >= NOW() - v_interval
  GROUP BY ca.analysis_stage
  ORDER BY ca.analysis_stage;
END;
$$;

-- Grant execute to service role only
REVOKE ALL ON FUNCTION get_content_analysis_aggregates(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION get_content_analysis_aggregates(UUID, TEXT) TO service_role;

COMMENT ON FUNCTION get_content_analysis_aggregates(UUID, TEXT) IS
  'Aggregated content analysis statistics — sentiment, topics, frameworks, hooks, virality predictions.
   p_time_range accepts: 7d, 14d, 30d, 90d (default: 30d)';
