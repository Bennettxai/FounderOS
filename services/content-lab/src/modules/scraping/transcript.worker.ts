import { Inject, Injectable, Logger } from "@nestjs/common";
import PgBoss from "pg-boss";
import { BaseWorker } from "../jobs/base.worker";
import { SupabaseService } from "../supabase/supabase.service";
import { QUEUE_NAMES, CRON_SCHEDULES, PG_BOSS_TOKEN } from "../../config/constants";
import type { TranscriptJobPayload } from "../../shared/types/jobs";

@Injectable()
export class TranscriptWorker extends BaseWorker<TranscriptJobPayload> {
  protected readonly queueName = QUEUE_NAMES.TRANSCRIPT;
  protected readonly logger = new Logger(TranscriptWorker.name);

  constructor(
    private readonly supabase: SupabaseService,
    // Fix (2026-11-23): without @Inject the subclass inherited BaseWorker's
    // parameter metadata (PG_BOSS at index 0), so Nest could not build the
    // worker and CINTEL's backend did not boot.
    @Inject(PG_BOSS_TOKEN) boss: PgBoss,
  ) {
    super(boss);
  }

  async onModuleInit(): Promise<void> {
    await this.boss.schedule(
      this.queueName,
      CRON_SCHEDULES.TRANSCRIPT_DRAIN,
      {},
    );
    await super.onModuleInit();
  }

  protected async process(
    job: PgBoss.Job<TranscriptJobPayload>,
  ): Promise<void> {
    const { post_id, video_url, external_id } = job.data;

    this.logger.log(
      `[transcript] Processing video ${external_id} (post ${post_id})`,
    );

    const db = this.supabase.getServiceRoleClient();

    // Check if transcript already exists
    const { data: existing } = await db
      .from("posts")
      .select("transcript")
      .eq("id", post_id)
      .single();

    if (existing?.transcript) {
      this.logger.log(
        `[transcript] Skipping ${external_id} — transcript already exists`,
      );
      return;
    }

    // Attempt to fetch transcript from YouTube caption track
    // The full InnerTube integration runs in Deno edge functions.
    // Here we mark the job as needing edge function processing.
    const transcript = await this.fetchTranscript(video_url, external_id);

    if (!transcript) {
      this.logger.warn(
        `[transcript] No transcript available for ${external_id}`,
      );
      // Update to mark as attempted (null transcript is valid)
      await db
        .from("posts")
        .update({
          transcript_fetched_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", post_id);
      return;
    }

    const { error } = await db
      .from("posts")
      .update({
        transcript,
        transcript_fetched_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("id", post_id);

    if (error) {
      throw new Error(
        `Failed to save transcript for post ${post_id}: ${error.message}`,
      );
    }

    this.logger.log(
      `[transcript] Saved ${transcript.length} chars for video ${external_id}`,
    );
  }

  private async fetchTranscript(
    _videoUrl: string,
    videoId: string,
  ): Promise<string | null> {
    // Primary strategy: YouTube auto-caption XML endpoint
    // Format: https://www.youtube.com/api/timedtext?v={id}&lang=en
    const captionUrl = `https://www.youtube.com/api/timedtext?v=${videoId}&lang=en&fmt=vtt`;

    try {
      const response = await fetch(captionUrl, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (compatible; CINTEL/1.0; +https://cintel.app)",
        },
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) return null;

      const text = await response.text();
      if (!text.trim()) return null;

      // Strip VTT headers and timing marks
      const lines = text
        .split("\n")
        .filter((line) => {
          const trimmed = line.trim();
          return (
            trimmed &&
            !trimmed.startsWith("WEBVTT") &&
            !trimmed.match(/^\d{2}:\d{2}/) &&
            !trimmed.match(/^-->/) &&
            !trimmed.match(/^\d+$/)
          );
        })
        .map((line) => line.trim());

      return lines.join(" ").replace(/\s+/g, " ").trim() || null;
    } catch {
      return null;
    }
  }
}
