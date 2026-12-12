/**
 * Apify result normalization, creator matching, and avatar extraction.
 * Ported from supabase/functions/_shared/postNormalizer.ts for Node.js/NestJS.
 */

export type Platform =
  | "youtube"
  | "instagram"
  | "tiktok"
  | "twitter"
  | "linkedin"
  | "facebook";

export interface ApifyPostResult {
  platform: Platform;
  external_id?: string;
  post_url: string;
  caption?: string;
  content_type?: string;
  // W10: unknown counts are null, never 0; negatives (IG likesCount -1) are null.
  views?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  saves?: number | null;
  quotes?: number | null;
  thumbnail_url?: string;
  media_url?: string;
  posted_at?: string;
  duration_seconds?: number;
  hashtags?: string[];
  mentions?: string[];
  transcript?: string;
}

/** W10: a metric is a finite non-negative number, else null ("Not reported"). */
export function nonNegative(...vals: unknown[]): number | null {
  for (const v of vals) {
    if (v === undefined || v === null || v === "") continue;
    const n = typeof v === "number" ? v : Number(v);
    if (!Number.isFinite(n) || n < 0) return null;
    return n;
  }
  return null;
}

export function parseDuration(d: unknown): number {
  if (typeof d === "number") return Math.round(d);
  if (typeof d === "string") {
    const iso = d.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (iso) {
      return (
        Number(iso[1] ?? 0) * 3600 +
        Number(iso[2] ?? 0) * 60 +
        Number(iso[3] ?? 0)
      );
    }
    const parts = d.split(":").map(Number);
    if (parts.length >= 2 && parts.every((p) => !isNaN(p))) {
      return parts.reduce((acc, v) => acc * 60 + v, 0);
    }
    const num = Number(d);
    if (!isNaN(num)) return Math.round(num);
  }
  return 0;
}

export function extractHashtags(text: string | undefined | null): string[] {
  if (!text) return [];
  return (text.match(/#\w+/g) ?? []).map((h) => h.slice(1));
}

export function parseTimestamp(ts: unknown): string | undefined {
  if (!ts) return undefined;
  if (typeof ts === "string") return new Date(ts).toISOString();
  if (typeof ts === "number") {
    return new Date(ts > 1e10 ? ts : ts * 1000).toISOString();
  }
  return undefined;
}

/**
 * One record of an Apify actor's dataset. Its shape differs per actor and per
 * actor version, so the normalizers read it field by field with `??`
 * fallbacks instead of through a declared type.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped third-party JSON, read defensively field by field
type RawItem = any;

function normalizeInstagram(item: RawItem): ApifyPostResult {
  const caption: string = item.caption ?? item.text ?? "";
  return {
    platform: "instagram",
    external_id: item.shortCode ?? item.id,
    post_url: item.url ?? `https://www.instagram.com/p/${item.shortCode}/`,
    caption,
    content_type: item.videoUrl
      ? "video"
      : item.type === "Sidecar"
        ? "carousel"
        : item.type === "Video"
          ? "reel"
          : "image",
    views: nonNegative(item.videoViewCount, item.videoPlayCount),
    likes: nonNegative(item.likesCount, item.likeCount),
    comments: nonNegative(item.commentsCount),
    shares: null,
    saves: null,
    thumbnail_url: item.displayUrl ?? item.thumbnailUrl,
    media_url: item.videoUrl ?? item.displayUrl,
    posted_at: parseTimestamp(item.timestamp),
    duration_seconds: parseDuration(item.videoDuration ?? item.duration),
    hashtags: (item.hashtags as string[]) ?? extractHashtags(caption),
    mentions:
      (item.mentions as string[]) ??
      (caption.match(/@[\w.]+/g) ?? []).map((m: string) => m.slice(1)),
  };
}

function normalizeYoutube(item: RawItem): ApifyPostResult {
  const caption: string = item.title ?? item.text ?? "";
  return {
    platform: "youtube",
    external_id: item.id ?? item.videoId,
    post_url:
      item.url ?? `https://www.youtube.com/watch?v=${item.id ?? item.videoId}`,
    caption,
    content_type: item.isShort ? "short" : "video",
    views: nonNegative(item.viewCount, item.views),
    likes: nonNegative(item.likes),
    comments: nonNegative(item.commentsCount, item.commentCount),
    shares: null,
    saves: null,
    thumbnail_url: item.thumbnailUrl ?? item.thumbnail,
    media_url: item.url,
    posted_at: item.date ? new Date(item.date).toISOString() : undefined,
    duration_seconds: parseDuration(item.duration),
    hashtags:
      (item.hashtags as string[]) ??
      (item.tags as string[]) ??
      extractHashtags(caption),
    transcript: item.subtitles ?? item.transcript ?? "",
  };
}

function normalizeTiktok(item: RawItem): ApifyPostResult {
  return {
    platform: "tiktok",
    external_id: item.id ?? item.videoId,
    post_url:
      item.webVideoUrl ??
      item.url ??
      `https://www.tiktok.com/@${item.authorMeta?.name}/video/${item.id}`,
    caption: item.text ?? item.desc,
    content_type: "video",
    views: nonNegative(item.playCount, item.views),
    likes: nonNegative(item.diggCount, item.likes),
    comments: nonNegative(item.commentCount, item.comments),
    shares: nonNegative(item.shareCount),
    saves: nonNegative(item.collectCount),
    thumbnail_url: item.coverUrl ?? item.cover,
    media_url: item.videoUrl,
    posted_at: parseTimestamp(item.createTime),
    duration_seconds: parseDuration(item.videoMeta?.duration ?? item.duration),
    hashtags:
      (item.hashtags as { name?: string }[])
        ?.map((h: RawItem) => (typeof h === "string" ? h : (h.name ?? "")))
        .filter(Boolean) ?? [],
  };
}

function normalizeTwitter(item: RawItem): ApifyPostResult {
  const caption: string = item.fullText ?? item.full_text ?? item.text ?? "";
  const media = item.entities?.media?.[0];
  const videoUrl = item.extended_entities?.media?.[0]?.video_info?.variants
    ?.filter((v: RawItem) => v.content_type === "video/mp4")
    ?.sort((a: RawItem, b: RawItem) => (b.bitrate ?? 0) - (a.bitrate ?? 0))?.[0]?.url;
  return {
    platform: "twitter",
    external_id: item.id ?? item.id_str,
    post_url:
      item.url ?? item.twitterUrl ?? `https://x.com/i/status/${item.id}`,
    caption,
    content_type: videoUrl ? "video" : media ? "image" : "text",
    views: nonNegative(item.viewCount, item.views, item.view_count),
    likes: nonNegative(item.likeCount, item.favorite_count, item.likes),
    comments: nonNegative(item.replyCount, item.reply_count),
    shares: nonNegative(item.retweetCount, item.retweet_count),
    quotes: nonNegative(item.quoteCount, item.quote_count),
    saves: nonNegative(item.bookmarkCount, item.bookmark_count),
    thumbnail_url:
      media?.media_url_https ?? item.media?.photos?.[0]?.url ?? undefined,
    media_url:
      videoUrl ??
      media?.media_url_https ??
      item.media?.photos?.[0]?.url ??
      undefined,
    posted_at: item.createdAt
      ? new Date(item.createdAt).toISOString()
      : item.created_at
        ? new Date(item.created_at).toISOString()
        : undefined,
    hashtags: item.entities?.hashtags?.map((h: RawItem) => h.text) ?? [],
    mentions:
      item.entities?.user_mentions?.map((m: RawItem) => m.screen_name) ?? [],
  };
}

function normalizeLinkedin(item: RawItem): ApifyPostResult {
  const caption: string = item.content ?? item.text ?? item.commentary ?? "";
  return {
    platform: "linkedin",
    external_id: item.shareUrn ?? item.entityId ?? item.urn ?? item.id,
    post_url: item.linkedinUrl ?? item.url ?? item.postUrl,
    caption,
    content_type: item.videoUrl
      ? "video"
      : (item.postImages as unknown[])?.length > 1
        ? "carousel"
        : item.image || (item.postImages as unknown[])?.length === 1
          ? "image"
          : "text",
    views: nonNegative(item.engagement?.views, item.numImpressions, item.views),
    likes: nonNegative(item.engagement?.likes, item.numLikes, item.likes),
    comments: nonNegative(item.engagement?.comments, item.numComments, typeof item.comments === "number" ? item.comments : null),
    shares: nonNegative(item.engagement?.shares, item.numShares),
    saves: null,
    thumbnail_url: item.postImages?.[0]?.url ?? item.image ?? undefined,
    media_url: item.postImages?.[0]?.url ?? item.videoUrl ?? item.image,
    posted_at: item.postedAt?.date
      ? new Date(item.postedAt.date).toISOString()
      : item.postedAt?.timestamp
        ? new Date(item.postedAt.timestamp).toISOString()
        : item.postedAt
          ? new Date(item.postedAt).toISOString()
          : undefined,
    hashtags: (item.hashtags as string[]) ?? extractHashtags(caption),
  };
}

function normalizeFacebook(item: RawItem): ApifyPostResult {
  const caption: string = item.text ?? item.message ?? item.story ?? "";
  return {
    platform: "facebook",
    external_id: item.postId ?? item.id,
    post_url: item.url ?? item.postUrl ?? "",
    caption,
    content_type: item.videoUrl
      ? "video"
      : (item.imageUrl ?? item.image)
        ? "image"
        : "text",
    views: nonNegative(item.viewCount, item.views),
    likes: nonNegative(item.likesCount, item.likes, item.reactions),
    comments: nonNegative(item.commentsCount, item.comments),
    shares: nonNegative(item.sharesCount, item.shares),
    saves: null,
    thumbnail_url: item.imageUrl ?? item.image ?? undefined,
    media_url: item.videoUrl ?? item.imageUrl ?? item.image,
    posted_at: item.time
      ? new Date(item.time).toISOString()
      : parseTimestamp(item.timestamp),
    duration_seconds: parseDuration(item.videoLengthSeconds),
    hashtags: (item.hashtags as string[]) ?? extractHashtags(caption),
  };
}

const NORMALIZERS: Record<Platform, (item: RawItem) => ApifyPostResult> = {
  instagram: normalizeInstagram,
  youtube: normalizeYoutube,
  tiktok: normalizeTiktok,
  twitter: normalizeTwitter,
  linkedin: normalizeLinkedin,
  facebook: normalizeFacebook,
};

export function normalizeApifyResults(
  platform: Platform,
  results: unknown[],
): ApifyPostResult[] {
  const normalizer = NORMALIZERS[platform];
  if (!normalizer) {
    return results
      .map((item) => {
        const i = item as Record<string, unknown>;
        return {
          platform,
          post_url: String(i["url"] ?? ""),
          caption: String(i["text"] ?? i["caption"] ?? ""),
        };
      })
      .filter((p) => p.post_url);
  }
  return results.map(normalizer).filter((p) => p.post_url);
}

interface CreatorRef {
  id: string;
  handle: string;
  platform: string;
  workspace_id?: string;
}

export function matchPostToCreator(
  post: ApifyPostResult,
  platformCreators: CreatorRef[],
): CreatorRef | undefined {
  if (platformCreators.length === 0) return undefined;
  if (platformCreators.length === 1) return platformCreators[0];

  const postUrl = (post.post_url ?? "").toLowerCase();

  for (const creator of platformCreators) {
    const handle = (creator.handle ?? "").toLowerCase();
    if (!handle) continue;

    if (postUrl.includes(handle)) return creator;

    switch (creator.platform) {
      case "instagram":
        if (postUrl.includes(`instagram.com/${handle}`)) return creator;
        break;
      case "youtube":
        if (
          postUrl.includes(`youtube.com/@${handle}`) ||
          postUrl.includes(`youtube.com/channel/${handle}`)
        )
          return creator;
        break;
      case "tiktok":
        if (postUrl.includes(`tiktok.com/@${handle}`)) return creator;
        break;
      case "twitter":
        if (
          postUrl.includes(`twitter.com/${handle}`) ||
          postUrl.includes(`x.com/${handle}`)
        )
          return creator;
        break;
      case "linkedin":
        if (postUrl.includes(`linkedin.com/in/${handle}`)) return creator;
        break;
      case "facebook":
        if (postUrl.includes(`facebook.com/${handle}`)) return creator;
        break;
    }
  }

  console.warn(
    `[postNormalizer] Could not match post ${postUrl} to any creator, defaulting to first`,
  );
  return platformCreators[0];
}

export function extractAvatarUrls(
  platform: Platform,
  rawResults: unknown[],
): Map<string, string> {
  const avatars = new Map<string, string>();

  for (const raw of rawResults) {
    const item = raw as Record<string, RawItem>;
    let handle: string | undefined;
    let avatarUrl: string | undefined;

    switch (platform) {
      case "instagram":
        handle = item["ownerUsername"] ?? item["owner"]?.username;
        avatarUrl =
          item["ownerProfilePicUrl"] ??
          item["profilePicUrl"] ??
          item["ownerProfilePicUrlHd"];
        break;
      case "youtube":
        handle =
          item["channelHandle"]?.replace(/^@/, "") ??
          item["channelName"] ??
          item["channelTitle"];
        avatarUrl =
          item["channelThumbnail"] ??
          item["authorThumbnail"] ??
          item["authorAvatar"];
        break;
      case "tiktok":
        handle = item["authorMeta"]?.name ?? item["author"]?.uniqueId;
        avatarUrl = item["authorMeta"]?.avatar ?? item["author"]?.avatarThumb;
        break;
      case "twitter":
        handle = item["user"]?.screen_name ?? item["author"]?.userName;
        avatarUrl =
          item["user"]?.profile_image_url_https ??
          item["author"]?.profilePicture;
        if (avatarUrl) {
          avatarUrl = avatarUrl.replace("_normal.", "_400x400.");
        }
        break;
      case "linkedin":
        handle =
          item["author"]?.publicIdentifier ??
          item["authorProfileUrl"]?.match(/\/(?:in|company)\/([^/?#]+)/)?.[1];
        avatarUrl =
          item["author"]?.avatar?.url ??
          item["authorProfileImage"] ??
          item["authorImage"];
        break;
      case "facebook":
        handle = item["pageName"] ?? item["userName"] ?? item["authorName"];
        avatarUrl =
          item["authorProfilePicture"] ??
          item["userProfilePic"] ??
          item["pageLogo"];
        break;
    }

    if (handle && avatarUrl && !avatars.has(handle.toLowerCase())) {
      avatars.set(handle.toLowerCase(), avatarUrl);
    }
  }

  return avatars;
}
