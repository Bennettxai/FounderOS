/**
 * Platform detection utilities.
 * Ported from supabase/functions/_shared/platformUtils.ts for Node.js/NestJS.
 */

export type Platform =
  | "youtube"
  | "instagram"
  | "tiktok"
  | "twitter"
  | "linkedin"
  | "facebook"
  | "reddit"
  | "bluesky"
  | "substack"
  | "threads"
  | "podcast"
  | "blog"
  | "github"
  | "other";

export const detectPlatform = (url: string): Platform | null => {
  if (url.includes("youtube.com") || url.includes("youtu.be")) return "youtube";
  if (url.includes("instagram.com")) return "instagram";
  if (url.includes("tiktok.com")) return "tiktok";
  if (url.includes("twitter.com") || url.includes("x.com")) return "twitter";
  if (url.includes("linkedin.com")) return "linkedin";
  if (
    url.includes("facebook.com") ||
    url.includes("fb.com") ||
    url.includes("fb.watch")
  )
    return "facebook";
  if (url.includes("reddit.com")) return "reddit";
  if (url.includes("bsky.app") || url.includes("bsky.social")) return "bluesky";
  if (url.includes("substack.com")) return "substack";
  if (url.includes("threads.net")) return "threads";
  if (url.includes("github.com")) return "github";
  if (
    url.includes("spotify.com/show") ||
    url.includes("podcasts.apple.com") ||
    url.includes("pod.link")
  )
    return "podcast";
  if (
    url.includes("medium.com") ||
    url.includes("dev.to") ||
    url.includes("hashnode.")
  )
    return "blog";
  return null;
};

export const extractHandle = (
  url: string,
  platform: Platform | null,
): string => {
  try {
    const urlObj = new URL(url);
    const path = urlObj.pathname.replace(/^\/+|\/+$/g, "");

    switch (platform) {
      case "youtube":
        if (path.startsWith("@")) return path.slice(1);
        if (path.startsWith("c/")) return path.slice(2);
        if (path.startsWith("channel/")) return path.slice(8);
        return path;
      case "instagram":
      case "twitter":
      case "tiktok":
      case "threads":
        return path.replace("@", "").split("/")[0] ?? "";
      case "linkedin":
        if (path.startsWith("in/")) return path.slice(3);
        if (path.startsWith("company/")) return path.slice(8);
        return path;
      case "reddit":
        if (path.startsWith("user/")) return path.slice(5).split("/")[0] ?? "";
        if (path.startsWith("r/")) return path.slice(2).split("/")[0] ?? "";
        return path;
      case "bluesky":
        if (path.startsWith("profile/"))
          return path.slice(8).split("/")[0] ?? "";
        return urlObj.hostname.replace(".bsky.social", "");
      case "substack":
        return urlObj.hostname.replace(".substack.com", "");
      case "github":
        return path.split("/")[0] ?? "";
      case "podcast":
      case "blog":
      case "other":
        return path.split("/").filter(Boolean)[0] ?? urlObj.hostname;
      default:
        return path;
    }
  } catch {
    return "";
  }
};

export const buildProfileUrl = (handle: string, platform: Platform): string => {
  const h = handle.replace(/^@/, "").trim();
  switch (platform) {
    case "youtube":
      return `https://www.youtube.com/@${h}`;
    case "instagram":
      return `https://www.instagram.com/${h}`;
    case "tiktok":
      return `https://www.tiktok.com/@${h}`;
    case "twitter":
      return `https://x.com/${h}`;
    case "linkedin":
      return `https://www.linkedin.com/in/${h}`;
    case "reddit":
      return `https://www.reddit.com/user/${h}`;
    case "bluesky":
      return h.includes(".")
        ? `https://bsky.app/profile/${h}`
        : `https://bsky.app/profile/${h}.bsky.social`;
    case "substack":
      return `https://${h}.substack.com`;
    case "threads":
      return `https://www.threads.net/@${h}`;
    case "github":
      return `https://github.com/${h}`;
    case "facebook":
      return `https://www.facebook.com/${h}`;
    default:
      return `https://${h}`;
  }
};
