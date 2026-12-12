/** Shared measure types (M03 §6.4 M1, ported from GladOS Lab v2 04 §3). */

export type LabPlatform = "instagram" | "tiktok" | "youtube" | "twitter" | "linkedin" | "facebook";
export type Surface = "short" | "long" | "reel" | "image" | "carousel" | "text" | "video";
export type Epoch = "current" | "yt_shorts_pre_2025_03_31";
export type MetricBasis = "views" | "x_action" | "li_reactions";
export type Confidence = "high" | "ok" | "low";
export type VolatilityClass = "steady" | "normal" | "swingy";
export type Quadrant = "loyal" | "ideal" | "dud" | "clickbait";
export type TrajectoryClass = "burst" | "critical" | "slow";

/** One metrics read of a post (post_metrics). Unknown counts are null, never 0 (W10). */
export type MetricRead = {
  capturedAt: string;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  quotes?: number | null;
};

/** A post as the measures see it. */
export type MeasurePost = {
  id: string;
  sourceId: string;
  platform: LabPlatform;
  contentType: string | null;
  postedAt: string;
  owned: boolean;
  exoReason?: string | null;
  reads: readonly MetricRead[];
};
