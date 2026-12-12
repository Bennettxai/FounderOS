import { Injectable, Logger } from "@nestjs/common";
import { SupabaseService } from "../supabase/supabase.service";
import type { ExportJobPayload } from "../../shared/types/jobs";

export interface ExportResult {
  export_id: string;
  workspace_id: string;
  user_id: string;
  format: string;
  row_count: number;
  data: string; // CSV or JSON stringified
  exported_at: string;
}

@Injectable()
export class ExportService {
  private readonly logger = new Logger(ExportService.name);

  constructor(private readonly supabase: SupabaseService) {}

  async exportPosts(payload: ExportJobPayload): Promise<ExportResult> {
    const db = this.supabase.getServiceRoleClient();
    const { workspace_id, user_id, export_format, filters } = payload;

    this.logger.log(
      `[export] Exporting ${export_format} for workspace ${workspace_id}`,
    );

    let query = db
      .from("posts")
      .select(
        `
        id,
        platform,
        external_id,
        post_url,
        caption,
        content_type,
        views,
        likes,
        comments,
        shares,
        saves,
        viral_score,
        engagement_rate,
        thumbnail_url,
        posted_at,
        scraped_at,
        hashtags,
        creators!inner(handle, display_name)
      `,
      )
      .eq("workspace_id", workspace_id)
      .order("posted_at", { ascending: false })
      .limit(10_000);

    if (filters?.platform) {
      query = query.eq("platform", filters.platform);
    }
    if (filters?.date_from) {
      query = query.gte("posted_at", filters.date_from);
    }
    if (filters?.date_to) {
      query = query.lte("posted_at", filters.date_to);
    }
    if (filters?.creator_id) {
      query = query.eq("creator_id", filters.creator_id);
    }

    const { data: posts, error } = await query;

    if (error) {
      throw new Error(`Export query failed: ${error.message}`);
    }

    const rows = posts ?? [];
    let data: string;

    if (export_format === "csv") {
      data = this.toCsv(rows);
    } else {
      data = JSON.stringify(rows, null, 2);
    }

    const exportId = crypto.randomUUID();
    const exportedAt = new Date().toISOString();

    // Record export history
    await db.from("export_history").insert({
      id: exportId,
      workspace_id,
      user_id,
      export_format,
      row_count: rows.length,
      exported_at: exportedAt,
      filters: filters ?? {},
    });

    this.logger.log(
      `[export] Exported ${rows.length} rows (${export_format}) for workspace ${workspace_id}`,
    );

    return {
      export_id: exportId,
      workspace_id,
      user_id,
      format: export_format,
      row_count: rows.length,
      data,
      exported_at: exportedAt,
    };
  }

  private toCsv(rows: unknown[]): string {
    if (rows.length === 0) return "";

    const firstRow = rows[0] as Record<string, unknown>;
    const headers = Object.keys(firstRow);
    const csvLines: string[] = [headers.join(",")];

    for (const row of rows as Record<string, unknown>[]) {
      const values = headers.map((h) => {
        const val = row[h];
        if (val === null || val === undefined) return "";
        if (typeof val === "object")
          return `"${JSON.stringify(val).replace(/"/g, '""')}"`;
        const str = String(val);
        return str.includes(",") || str.includes('"') || str.includes("\n")
          ? `"${str.replace(/"/g, '""')}"`
          : str;
      });
      csvLines.push(values.join(","));
    }

    return csvLines.join("\n");
  }
}
