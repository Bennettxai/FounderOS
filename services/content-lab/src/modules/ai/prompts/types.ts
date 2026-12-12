/**
 * Analysis result type — ported from supabase/functions/_shared/analysisPrompts.ts
 * Keep in sync with the edge function version.
 */
export interface AnalysisResult {
  overall_sentiment:
    | "very_positive"
    | "positive"
    | "neutral"
    | "negative"
    | "very_negative";
  sentiment_score: number;
  hook_text: string | null;
  hook_style: string | null;
  content_structure: string | null;
  target_audience: string | null;
  topics: string[];
  key_insights: string[];
  common_questions: string[];
  tool_mentions: string[];
  cta_type: string | null;
  content_format_notes: string | null;
  content_type_classification:
    | "news"
    | "alert"
    | "tool"
    | "tutorial"
    | "authority"
    | "case_study"
    | "comparison"
    | "listicle"
    | "story"
    | "engagement_bait"
    | "promotion";
  primary_content_format?: string | null;
  target_audience_persona?: string | null;
  content_pillar?: string | null;
  // Stage 2: Enhanced audience analysis
  notable_quotes?: Array<{ text: string; author: string }>;
  pain_points?: Array<{ text: string; urgency: "high" | "medium" | "low" }>;
  audience_sentiment_confidence?: number;
  // Stage 3: Enhanced synthesis
  actionable_takeaways?: Array<{
    text: string;
    effort: "low" | "medium" | "high";
  }>;
  content_audience_fit_score?: number;
  replicate_this?: string[];
  framework: {
    type: string;
    hook_style: string;
    hook_text: string;
    structure: string[];
    emotional_triggers: string[];
    target_audience: string;
    content_format: string;
    estimated_production_effort: string;
    replicability_score: number;
  };
}

export interface PostContext {
  platform: string;
  content_type?: string | null;
  caption: string;
  transcript?: string;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  saves?: number;
  hashtags?: string[];
  posted_at?: string | null;
}

export interface Insight {
  text: string;
  category: "trend" | "opportunity" | "alert" | "performance";
  confidence: number;
}

export type TimeRange = "7d" | "14d" | "30d";
