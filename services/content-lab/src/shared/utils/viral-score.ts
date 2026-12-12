/**
 * Viral score calculation — shared between scraping workers and scoring service.
 *
 * Scoring breakdown (0-100):
 *   Views component:      0-25 pts
 *   Engagement rate:       0-35 pts
 *   Comment ratio:         0-20 pts
 *   Share ratio:           0-20 pts
 *   x platform multiplier
 *
 * Enhanced scoring (optional, backward-compatible):
 *   + Engagement velocity bonus:  0-10 pts
 *   + Content format weight:      0.8x-1.3x multiplier
 *   + Audience quality factor:    0-5 pts
 */

export type Platform =
  | "youtube"
  | "instagram"
  | "tiktok"
  | "twitter"
  | "linkedin"
  | "facebook";

interface PostMetrics {
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  platform: string;
}

/** Optional enhanced scoring parameters — all fields optional for backward compatibility */
export interface EnhancedScoringParams {
  posted_at?: string | null;
  scraped_at?: string | null;
  content_type?: string | null;
  audience_sentiment?: number | null;
  discussion_depth?: number | null;
}

const PLATFORM_MULTIPLIERS: Record<string, number> = {
  tiktok: 1.2,
  instagram: 1.0,
  youtube: 0.8,
  twitter: 1.1,
  linkedin: 0.9,
  facebook: 0.95,
};

/**
 * Content format weights — shorts/reels score higher for same engagement
 * because they achieve metrics faster in algorithmic feeds.
 */
export const FORMAT_WEIGHTS: Record<string, number> = {
  youtube_short: 1.3,
  youtube_video: 1.0,
  tiktok: 1.2,
  instagram_reel: 1.2,
  instagram_post: 0.9,
  instagram_carousel: 0.95,
  twitter: 1.1,
  linkedin: 0.8,
  facebook: 0.9,
};

/**
 * Platform-average views per hour in the first 24h.
 * Used as baseline to compute velocity score.
 * Conservative estimates based on median creator performance.
 */
const PLATFORM_AVG_VIEWS_PER_HOUR: Record<string, number> = {
  youtube: 500,
  tiktok: 2000,
  instagram: 800,
  twitter: 1500,
  linkedin: 200,
  facebook: 400,
};

/**
 * Calculate engagement velocity — how fast views accumulated relative to post age.
 * Returns a score 0-10 based on views/hour vs platform average.
 */
export function calculateEngagementVelocity(
  views: number,
  postedAt: string,
  platform: string,
  scrapedAt?: string | null,
): number {
  if (views <= 0) return 0;

  const postedTime = new Date(postedAt).getTime();
  const capturedTime = scrapedAt ? new Date(scrapedAt).getTime() : Date.now();

  if (isNaN(postedTime) || isNaN(capturedTime)) return 0;

  const hoursElapsed = Math.max(
    (capturedTime - postedTime) / (1000 * 60 * 60),
    0.1,
  );

  const effectiveHours = Math.min(hoursElapsed, 24);
  const viewsPerHour = views / effectiveHours;

  const platformAvg = PLATFORM_AVG_VIEWS_PER_HOUR[platform] ?? 500;
  const velocityRatio = viewsPerHour / platformAvg;

  if (velocityRatio >= 10) return 10;
  if (velocityRatio >= 5) return 7;
  if (velocityRatio >= 3) return 5;
  if (velocityRatio >= 2) return 4;
  if (velocityRatio >= 1) return 2;
  if (velocityRatio >= 0.5) return 1;
  return 0;
}

/**
 * Resolve the format weight multiplier from a content_type string and platform.
 */
export function getFormatWeight(
  platform: string,
  contentType?: string | null,
): number {
  if (!contentType) return 1.0;

  const ct = contentType.toLowerCase();

  if (platform === "youtube") {
    if (ct === "short" || ct === "shorts" || ct === "youtube_short")
      return FORMAT_WEIGHTS["youtube_short"] ?? 1.3;
    return FORMAT_WEIGHTS["youtube_video"] ?? 1.0;
  }

  if (platform === "instagram") {
    if (ct === "reel" || ct === "reels" || ct === "instagram_reel")
      return FORMAT_WEIGHTS["instagram_reel"] ?? 1.2;
    if (ct === "carousel" || ct === "instagram_carousel")
      return FORMAT_WEIGHTS["instagram_carousel"] ?? 0.95;
    return FORMAT_WEIGHTS["instagram_post"] ?? 0.9;
  }

  return FORMAT_WEIGHTS[platform] ?? 1.0;
}

/**
 * Calculate audience quality bonus from Stage 2 analysis data.
 * Returns 0-5 bonus points.
 */
export function calculateAudienceQualityBonus(
  sentimentScore?: number | null,
  discussionDepth?: number | null,
): number {
  let bonus = 0;

  if (sentimentScore != null) {
    const normalizedSentiment = (sentimentScore + 1) / 2;
    bonus += Math.round(normalizedSentiment * 3);
  }

  if (discussionDepth != null && discussionDepth > 0) {
    if (discussionDepth >= 5) bonus += 2;
    else if (discussionDepth >= 2) bonus += 1;
  }

  return Math.min(bonus, 5);
}

export function calculateViralScore(
  post: PostMetrics,
  enhanced?: EnhancedScoringParams,
): number {
  const views = post.views ?? 0;
  const likes = post.likes ?? 0;
  const comments = post.comments ?? 0;
  const shares = post.shares ?? 0;
  const saves = post.saves ?? 0;

  if (views === 0 && likes === 0) return 0;

  const engagementRate =
    views > 0 ? ((likes + comments + shares + saves) / views) * 100 : 0;

  let score = 0;

  // Views component (0-25 points)
  if (views >= 10_000_000) score += 25;
  else if (views >= 1_000_000) score += 22;
  else if (views >= 500_000) score += 20;
  else if (views >= 100_000) score += 18;
  else if (views >= 50_000) score += 15;
  else if (views >= 10_000) score += 10;
  else if (views >= 1_000) score += 5;
  else score += Math.min(views / 200, 5);

  // Engagement rate component (0-35 points)
  if (engagementRate >= 10) score += 35;
  else if (engagementRate >= 7) score += 30;
  else if (engagementRate >= 5) score += 25;
  else if (engagementRate >= 3) score += 20;
  else if (engagementRate >= 2) score += 15;
  else if (engagementRate >= 1) score += 10;
  else score += Math.min(engagementRate * 10, 10);

  // Comment ratio (0-20 points)
  const commentRate = views > 0 ? (comments / views) * 100 : 0;
  if (commentRate >= 1) score += 20;
  else if (commentRate >= 0.5) score += 15;
  else if (commentRate >= 0.2) score += 10;
  else if (commentRate >= 0.1) score += 5;
  else score += Math.min(commentRate * 50, 5);

  // Share ratio (0-20 points)
  const shareRate = views > 0 ? (shares / views) * 100 : 0;
  if (shareRate >= 5) score += 20;
  else if (shareRate >= 2) score += 15;
  else if (shareRate >= 1) score += 10;
  else if (shareRate >= 0.5) score += 5;
  else score += Math.min(shareRate * 10, 5);

  if (enhanced) {
    if (enhanced.posted_at && views > 0) {
      score += calculateEngagementVelocity(
        views,
        enhanced.posted_at,
        post.platform,
        enhanced.scraped_at,
      );
    }

    if (
      enhanced.audience_sentiment != null ||
      enhanced.discussion_depth != null
    ) {
      score += calculateAudienceQualityBonus(
        enhanced.audience_sentiment,
        enhanced.discussion_depth,
      );
    }
  }

  const multiplier = PLATFORM_MULTIPLIERS[post.platform] ?? 1.0;
  let finalScore = score * multiplier;

  if (enhanced?.content_type) {
    const formatWeight = getFormatWeight(post.platform, enhanced.content_type);
    finalScore *= formatWeight;
  }

  return Math.min(100, Math.round(finalScore));
}

/**
 * Compute basic engagement rate as a decimal (0-1+).
 */
export function calculateEngagementRate(post: PostMetrics): number {
  const totalEngagement =
    (post.likes ?? 0) +
    (post.comments ?? 0) +
    (post.shares ?? 0) +
    (post.saves ?? 0);
  const denominator = (post.views ?? totalEngagement) || 1;
  return parseFloat((totalEngagement / denominator).toFixed(4));
}
