/**
 * Analysis prompts — ported IDENTICALLY from supabase/functions/_shared/analysisPrompts.ts.
 * Prompt text must remain byte-for-byte identical to the edge function versions.
 */
import type { PostContext } from "./types";

export const BASIC_SYSTEM_MSG =
  "You are a content analyst. Extract basic analysis from social media posts.";

export const FULL_SYSTEM_MSG =
  "You are an expert social media content analyst. Extract structured analysis from posts.";

export function buildBasicPrompt(post: PostContext): string {
  return `Analyze this social media post and extract basic insights.

POST DATA:
- Platform: ${post.platform}
- Content: ${post.caption.slice(0, 2000)}
- Views: ${post.views || 0}
- Likes: ${post.likes || 0}
- Comments: ${post.comments || 0}
- Shares: ${post.shares || 0}

Classify the content type and extract sentiment, topics, and key insights using the extract_analysis function.`;
}

export function buildFullPrompt(
  post: PostContext,
  contentToAnalyze: string,
): string {
  return `You are an expert content analyst specializing in social media viral content. Analyze the following social media post. Extract structured insights, classify the content type, and reverse-engineer the underlying content framework.

POST DATA:
- Platform: ${post.platform}
- Content Type: ${post.content_type || "unknown"}
- Content:
${contentToAnalyze}
- Views: ${post.views || 0}
- Likes: ${post.likes || 0}
- Comments: ${post.comments || 0}
- Shares: ${post.shares || 0}
- Saves: ${post.saves || 0}
- Hashtags: ${(post.hashtags || []).join(", ")}
- Posted: ${post.posted_at || "unknown"}

CONTENT TYPE CLASSIFICATION GUIDE:
- news: Breaking news or announcement ("OpenAI just released GPT-5")
- alert: Urgent update or warning ("This API is shutting down tomorrow")
- tool: New tool/product showcase ("I found this FREE alternative to...")
- tutorial: How-to or educational content ("How to build X in 10 minutes")
- authority: Thought leadership / opinion piece ("Why most AI agencies will fail")
- case_study: Results/proof/testimonial ("This agent makes $50K/month")
- comparison: X vs Y analysis ("Claude vs GPT vs Gemini")
- listicle: List-based content ("5 tools you need for...")
- story: Personal narrative ("How I went from $0 to $10K...")
- engagement_bait: Designed purely for engagement ("Agree or disagree?")
- promotion: Paid/sponsored content, product launch, affiliate

CONTENT FORMAT CLASSIFICATION:
- short_video: Under 60 seconds (TikTok, Reels, Shorts)
- long_video: Over 60 seconds (YouTube, IGTV)
- carousel: Multiple images/slides
- single_image: Single static image
- text_post: Text-only (tweets, LinkedIn text posts)
- story: Ephemeral/24h content
- live: Live broadcast content

CONTENT PILLAR CLASSIFICATION:
- educational: How-to, tutorial, tips, explainer
- entertainment: Humor, memes, trends, challenges
- inspirational: Motivation, success stories, transformation
- promotional: Product showcase, launch, sponsored
- community: Discussion, poll, Q&A, collaboration
- behind_scenes: Process, day-in-life, raw/unfiltered

TARGET AUDIENCE PERSONA:
Write a single sentence describing the ideal viewer (demographics + intent).

AUDIENCE ANALYSIS (Stage 2):
Extract audience-facing intelligence:
- notable_quotes: Extract exact quotes from the content WITH author attribution. Use "creator" if the creator said it, or the commenter's handle/name if from comments. Must include at least 1 quote.
- common_questions: Write complete questions the audience would ask after watching this (not fragments). Each should be a full interrogative sentence ending with "?".
- pain_points: Identify problems/frustrations the audience has. Categorize each by urgency:
  - high: Blocking issues, time-critical, costing money/opportunity
  - medium: Important but not urgent, affects productivity
  - low: Minor annoyance, nice-to-have improvement
- audience_sentiment_confidence: Rate 0.0-1.0 how confident you are in your sentiment assessment. 1.0 = explicit sentiment signals (emojis, tone words, direct statements). 0.5 = implied from context. 0.0 = no clear signals, pure guess.

SYNTHESIS & ACTIONABLE INSIGHTS (Stage 3):
- actionable_takeaways: Write 3-5 specific, immediately actionable items. BAD: "Consider posting more often". GOOD: "Post 3 short-form videos per week using the problem→solution→CTA structure shown here". Each must include an effort estimate:
  - low: Can do in under 1 hour
  - medium: Takes 1-4 hours
  - high: Requires 4+ hours or ongoing effort
- content_audience_fit_score: Score 0-100 how well this content matches its target audience. Consider: Is the topic relevant? Is the format right for the platform? Does the depth match audience sophistication?
- replicate_this: List 3-5 specific, concrete elements that made this content successful. Each should be replicable by another creator. BAD: "Good storytelling". GOOD: "Opens with '$0 to $50K' income claim to create curiosity gap".

FRAMEWORK EXTRACTION GUIDE:
Reverse-engineer HOW and WHY this content was structured. Identify:
- The framework type (e.g. problem_solution, before_after, listicle_with_cta, storytelling, contrarian_take, social_proof, tutorial_walkthrough)
- The structure/sections used (e.g. ["hook", "problem_setup", "solution_reveal", "proof", "cta"])
- Emotional triggers leveraged (e.g. fear_of_missing_out, desire_for_efficiency, curiosity, social_proof, urgency)
- Production effort (low/medium/high)
- Replicability score (0.0-1.0): how easily someone could replicate this content framework

Analyze this content and provide insights using the extract_analysis function.`;
}
