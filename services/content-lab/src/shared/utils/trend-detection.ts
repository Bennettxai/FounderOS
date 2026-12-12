/**
 * Cross-platform trend detection module.
 * Ported from supabase/functions/_shared/trendDetection.ts for Node.js/NestJS.
 */

export interface TrendSignal {
  topic: string;
  platforms: string[];
  velocity: "rising" | "peaking" | "declining";
  daily_counts: number[];
  avg_daily: number;
  current_daily: number;
  first_seen: string;
  confidence: number;
  related_post_ids: string[];
}

interface PostWithTopics {
  id: string;
  platform: string;
  posted_at: string;
  created_at: string;
  topics: string[];
}

export function detectTrends(
  posts: PostWithTopics[],
  lookbackDays: number = 7,
): TrendSignal[] {
  if (posts.length === 0) return [];

  const now = Date.now();
  const lookbackMs = lookbackDays * 24 * 60 * 60 * 1000;
  const cutoff = now - lookbackMs;

  const recentPosts = posts.filter((p) => {
    const ts = new Date(p.posted_at || p.created_at).getTime();
    return ts >= cutoff && !isNaN(ts);
  });

  if (recentPosts.length === 0) return [];

  const topicDayMap = new Map<
    string,
    Map<string, { count: number; platforms: Set<string>; postIds: string[] }>
  >();
  const topicFirstSeen = new Map<string, number>();

  for (const post of recentPosts) {
    if (!post.topics || post.topics.length === 0) continue;

    const postDate = new Date(post.posted_at || post.created_at);
    const dayKey = postDate.toISOString().split("T")[0] as string;

    for (const rawTopic of post.topics) {
      const topic = normalizeTopic(rawTopic);
      if (!topic) continue;

      if (!topicDayMap.has(topic)) {
        topicDayMap.set(topic, new Map());
      }

      const dayMap = topicDayMap.get(topic)!;
      if (!dayMap.has(dayKey)) {
        dayMap.set(dayKey, { count: 0, platforms: new Set(), postIds: [] });
      }

      const dayData = dayMap.get(dayKey)!;
      dayData.count++;
      dayData.platforms.add(post.platform);
      if (dayData.postIds.length < 10) {
        dayData.postIds.push(post.id);
      }

      const postTs = postDate.getTime();
      if (
        !topicFirstSeen.has(topic) ||
        postTs < (topicFirstSeen.get(topic) ?? 0)
      ) {
        topicFirstSeen.set(topic, postTs);
      }
    }
  }

  const dayKeys: string[] = [];
  for (let i = lookbackDays - 1; i >= 0; i--) {
    const d = new Date(now - i * 24 * 60 * 60 * 1000);
    dayKeys.push(d.toISOString().split("T")[0] as string);
  }

  const todayKey = dayKeys[dayKeys.length - 1] as string;
  const yesterdayKey =
    dayKeys.length >= 2 ? (dayKeys[dayKeys.length - 2] as string) : null;

  const trends: TrendSignal[] = [];

  for (const [topic, dayMap] of topicDayMap) {
    const dailyCounts = dayKeys.map((dk) => dayMap.get(dk)?.count ?? 0);

    const totalCount = dailyCounts.reduce((a, b) => a + b, 0);
    if (totalCount < 2) continue;

    const avgDaily = totalCount / lookbackDays;
    const currentDaily = dailyCounts[dailyCounts.length - 1] ?? 0;
    const prevDaily =
      dailyCounts.length >= 2 ? (dailyCounts[dailyCounts.length - 2] ?? 0) : 0;

    const recentPlatforms = new Set<string>();
    const last48hKeys = [todayKey];
    if (yesterdayKey) last48hKeys.push(yesterdayKey);

    for (const dk of last48hKeys) {
      const dd = dayMap.get(dk);
      if (dd) {
        for (const p of dd.platforms) {
          recentPlatforms.add(p);
        }
      }
    }

    const relatedPostIds: string[] = [];
    for (const [, dd] of dayMap) {
      for (const pid of dd.postIds) {
        if (relatedPostIds.length < 20 && !relatedPostIds.includes(pid)) {
          relatedPostIds.push(pid);
        }
      }
    }

    const isBreakout = currentDaily >= avgDaily * 2 && currentDaily >= 2;
    let velocity: "rising" | "peaking" | "declining";

    if (currentDaily > prevDaily && currentDaily >= avgDaily) {
      velocity = "rising";
    } else if (currentDaily >= prevDaily && isBreakout) {
      velocity = "peaking";
    } else {
      velocity = "declining";
    }

    let confidence = 0;
    confidence += Math.min(totalCount / 20, 0.3);
    confidence += Math.min(recentPlatforms.size / 3, 1) * 0.3;
    if (avgDaily > 0) {
      const breakoutRatio = currentDaily / avgDaily;
      confidence += Math.min(breakoutRatio / 5, 0.2);
    }
    if (currentDaily > 0) confidence += 0.2;
    confidence = Math.round(confidence * 100) / 100;

    trends.push({
      topic,
      platforms: [...recentPlatforms].sort(),
      velocity,
      daily_counts: dailyCounts,
      avg_daily: Math.round(avgDaily * 10) / 10,
      current_daily: currentDaily,
      first_seen: new Date(topicFirstSeen.get(topic) ?? now).toISOString(),
      confidence,
      related_post_ids: relatedPostIds,
    });
  }

  trends.sort((a, b) => {
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return b.current_daily - a.current_daily;
  });

  return trends;
}

function normalizeTopic(topic: string): string {
  return topic.toLowerCase().trim().replace(/\s+/g, " ");
}

export function formatTrendsForReport(
  trends: TrendSignal[],
  topN: number = 5,
): string {
  if (trends.length === 0) return "No trending topics detected.";

  const top = trends.slice(0, topN);

  const lines = top.map((t, i) => {
    const velocityIcon =
      t.velocity === "rising"
        ? "UP"
        : t.velocity === "peaking"
          ? "PEAK"
          : "DOWN";
    const platformList = t.platforms.join(", ");
    return `${i + 1}. "${t.topic}" [${velocityIcon}] — ${t.current_daily} posts today (avg ${t.avg_daily}/day) — platforms: ${platformList} — confidence: ${(t.confidence * 100).toFixed(0)}%`;
  });

  return lines.join("\n");
}

export function filterStrongTrends(trends: TrendSignal[]): TrendSignal[] {
  return trends.filter((t) => t.platforms.length >= 3 && t.confidence >= 0.5);
}
