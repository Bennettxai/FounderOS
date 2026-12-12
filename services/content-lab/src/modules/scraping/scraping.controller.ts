import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { z } from "zod";
import PgBoss from "pg-boss";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.guard";
import { SupabaseService } from "../supabase/supabase.service";
import { QUEUE_NAMES, PG_BOSS_TOKEN } from "../../config/constants";
import { isScrapingPlatform } from "../../shared/types/platform";
import type { ScrapeJobPayload } from "../../shared/types/jobs";

const ScrapeRequestSchema = z.object({
  workspace_id: z.guid(),
  creator_id: z.guid(),
  platform: z.enum([
    "youtube",
    "instagram",
    "tiktok",
    "twitter",
    "linkedin",
    "facebook",
  ]),
  handle: z.string().min(1).max(200),
  limit: z.number().int().min(1).max(500).default(30),
});

type ScrapeRequest = z.infer<typeof ScrapeRequestSchema>;

interface ScrapeResponse {
  jobId: string;
  message: string;
  queuedAt: string;
}

@Controller("scrape")
@UseGuards(AuthGuard)
export class ScrapingController {
  constructor(
    @Inject(PG_BOSS_TOKEN) private readonly boss: PgBoss,
    private readonly supabase: SupabaseService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.ACCEPTED)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async triggerScrape(
    @Body() rawBody: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ScrapeResponse> {
    const result = ScrapeRequestSchema.safeParse(rawBody);
    if (!result.success) {
      throw Object.assign(new Error("Validation failed"), {
        status: 400,
        details: z.flattenError(result.error),
      });
    }

    const body: ScrapeRequest = result.data;

    if (!isScrapingPlatform(body.platform)) {
      throw Object.assign(new Error("Unsupported platform"), { status: 400 });
    }

    // Verify the user is a member of this workspace
    const db = this.supabase.getServiceRoleClient();
    const { data: membership } = await db
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", body.workspace_id)
      .eq("user_id", user.id)
      .maybeSingle();

    if (!membership) {
      throw Object.assign(new Error("Access denied"), { status: 403 });
    }

    const payload: ScrapeJobPayload = {
      workspace_id: body.workspace_id,
      creator_id: body.creator_id,
      platform: body.platform,
      handle: body.handle,
      limit: body.limit,
    };

    const jobId = await this.boss.send(QUEUE_NAMES.SCRAPE, payload, {
      retryLimit: 3,
      retryBackoff: true,
      expireInSeconds: 600,
    });

    if (!jobId) {
      throw Object.assign(new Error("Failed to queue scrape job"), {
        status: 500,
      });
    }

    return {
      jobId,
      message: `Scrape job queued for ${body.platform}/${body.handle}`,
      queuedAt: new Date().toISOString(),
    };
  }
}
