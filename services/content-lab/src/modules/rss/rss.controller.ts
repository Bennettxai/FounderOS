/**
 * RSS Controller — REST endpoints for manual feed triggering and status
 *
 * POST /api/v1/feeds/fetch — Enqueue feed-fetch jobs via pg-boss
 * GET  /api/v1/feeds/status — Per-feed health status
 */

import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { WorkspaceAuthGuard } from "../../shared/guards/workspace-auth.guard";
import { SupabaseService } from "../supabase/supabase.service";
import PgBoss from "pg-boss";
import { PG_BOSS_TOKEN } from "../../config/constants";

interface FeedStatus {
  feed_id: string;
  name: string;
  last_fetched_at: string | null;
  consecutive_failures: number;
  next_scheduled_at: string | null;
  status: "healthy" | "degraded" | "failing" | "disabled";
}

@Controller("feeds")
@UseGuards(WorkspaceAuthGuard)
export class RssController {
  private readonly logger = new Logger(RssController.name);

  constructor(
    private readonly supabaseService: SupabaseService,
    @Inject(PG_BOSS_TOKEN) private readonly pgBoss: PgBoss,
  ) {}

  /**
   * POST /api/v1/feeds/fetch
   * Enqueue feed-fetch jobs. Returns 202 Accepted with queued count and job IDs.
   * workspace_id is read from the guard-provided request.workspaceId.
   */
  @Post("fetch")
  @HttpCode(HttpStatus.ACCEPTED)
  async triggerFetch(@Req() req: FastifyRequest & { workspaceId: string }) {
    const workspaceId = req.workspaceId;

    // Fetch all active sources for this workspace
    const supabase = this.supabaseService.getServiceRoleClient();
    const { data: sources } = await supabase
      .from("rss_sources")
      .select("id")
      .eq("workspace_id", workspaceId)
      .eq("is_active", true);

    const idsToQueue = (sources || []).map((s: { id: string }) => s.id);

    if (idsToQueue.length === 0) {
      return { queued: 0, jobIds: [] };
    }

    // Enqueue pg-boss jobs
    const jobIds: string[] = [];
    if (this.pgBoss) {
      for (const id of idsToQueue) {
        const jobId = await this.pgBoss.send("feed-poll", {
          type: "rss_source",
          source_id: id,
          workspace_id: workspaceId,
        });
        if (jobId) jobIds.push(jobId);
      }
    } else {
      this.logger.warn(
        "pg-boss not initialized — jobs not enqueued (stub mode)",
      );
    }

    this.logger.log(
      `Enqueued ${jobIds.length} feed-poll jobs for workspace ${workspaceId}`,
    );

    return { queued: jobIds.length, jobIds };
  }

  /**
   * GET /api/v1/feeds/status
   * Returns per-feed health status for the workspace.
   * workspace_id is read from the guard-provided request.workspaceId.
   */
  @Get("status")
  async getStatus(
    @Req() req: FastifyRequest & { workspaceId: string },
  ): Promise<{ feeds: FeedStatus[] }> {
    const workspaceId = req.workspaceId;

    const supabase = this.supabaseService.getServiceRoleClient();
    const { data: sources, error } = await supabase
      .from("rss_sources")
      .select(
        "id, name, last_fetched_at, error_count, is_active, last_error_at",
      )
      .eq("workspace_id", workspaceId)
      .order("name");

    if (error) {
      this.logger.error(`Failed to fetch feed status: ${error.message}`);
      return { feeds: [] };
    }

    const feeds: FeedStatus[] = (sources || []).map(
      (s: {
        id: string;
        name: string;
        last_fetched_at: string | null;
        error_count: number;
        is_active: boolean;
        last_error_at: string | null;
      }) => ({
        feed_id: s.id,
        name: s.name,
        last_fetched_at: s.last_fetched_at,
        consecutive_failures: s.error_count || 0,
        next_scheduled_at: null, // Computed by coordinator
        status: !s.is_active
          ? ("disabled" as const)
          : (s.error_count || 0) >= 5
            ? ("failing" as const)
            : (s.error_count || 0) >= 2
              ? ("degraded" as const)
              : ("healthy" as const),
      }),
    );

    return { feeds };
  }
}
