/**
 * RSSHub Service — NestJS port of supabase/functions/_shared/rsshub.ts
 *
 * Builds RSSHub-compatible feed URLs for supported platforms and provides
 * a health check for the RSSHub instance.
 */

import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

const RSSHUB_ROUTES: Readonly<Record<string, string>> = {
  youtube: "/youtube/user/{handle}",
  instagram: "/instagram/user/{handle}",
  tiktok: "/tiktok/user/{handle}",
  twitter: "/twitter/user/{handle}",
} as const;

export const SUPPORTED_PLATFORMS = [
  "youtube",
  "instagram",
  "tiktok",
  "twitter",
] as const;

export type RSSHubPlatform = (typeof SUPPORTED_PLATFORMS)[number];

@Injectable()
export class RsshubService {
  private readonly logger = new Logger(RsshubService.name);
  private readonly baseUrl: string;

  constructor(private readonly configService: ConfigService) {
    this.baseUrl = this.configService.get<string>(
      "RSSHUB_BASE_URL",
      "http://localhost:1200",
    );
  }

  /**
   * Build an RSSHub URL for a given platform and handle.
   * Returns null for unsupported platforms (e.g. LinkedIn).
   *
   * Ported from: supabase/functions/_shared/rsshub.ts#buildRSSHubURL
   */
  buildRSSHubURL(
    platform: string,
    handle: string,
    baseUrl?: string,
  ): string | null {
    const route = RSSHUB_ROUTES[platform];
    if (!route) {
      this.logger.debug(
        `Platform "${platform}" is not supported by RSSHub routing`,
      );
      return null;
    }

    const cleanHandle = handle.replace(/^@/, "");
    const base = (baseUrl ?? this.baseUrl).replace(/\/$/, "");

    return base + route.replace("{handle}", encodeURIComponent(cleanHandle));
  }

  /**
   * Build the native YouTube Atom feed URL from a channel ID.
   * This bypasses RSSHub and hits YouTube directly — no SSRF risk because
   * the channelId comes from the database, not user-supplied arbitrary URLs.
   *
   * Ported from: supabase/functions/_shared/rsshub.ts#buildYouTubeAtomURL
   */
  buildYouTubeAtomURL(channelId: string): string {
    return `https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`;
  }

  /**
   * Health-check the configured RSSHub instance.
   * Returns true if the instance responds with HTTP 200.
   */
  async checkHealth(): Promise<boolean> {
    const healthUrl = this.baseUrl.replace(/\/$/, "") + "/healthz";
    try {
      const response = await fetch(healthUrl, {
        signal: AbortSignal.timeout(5_000),
        headers: { "User-Agent": "CINTEL-RSS-Fetcher/2.0" },
      });
      const healthy = response.ok;
      if (!healthy) {
        this.logger.warn(
          `RSSHub health check failed: HTTP ${response.status} from ${healthUrl}`,
        );
      }
      return healthy;
    } catch (error) {
      this.logger.warn(
        `RSSHub health check unreachable at ${healthUrl}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }

  /**
   * Returns the list of platforms supported by the RSSHub routing table.
   */
  getSupportedPlatforms(): readonly RSSHubPlatform[] {
    return SUPPORTED_PLATFORMS;
  }
}
