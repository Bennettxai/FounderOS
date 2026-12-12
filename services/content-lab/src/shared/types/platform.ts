/**
 * Platform type definitions shared across the backend.
 */

export type ScrapingPlatform =
  | "youtube"
  | "instagram"
  | "tiktok"
  | "twitter"
  | "linkedin"
  | "facebook";

export type ExtendedPlatform =
  | ScrapingPlatform
  | "reddit"
  | "bluesky"
  | "substack"
  | "threads"
  | "podcast"
  | "blog"
  | "github"
  | "other";

export const SCRAPING_PLATFORMS: readonly ScrapingPlatform[] = [
  "youtube",
  "instagram",
  "tiktok",
  "twitter",
  "linkedin",
  "facebook",
] as const;

export function isScrapingPlatform(value: string): value is ScrapingPlatform {
  return SCRAPING_PLATFORMS.includes(value as ScrapingPlatform);
}
