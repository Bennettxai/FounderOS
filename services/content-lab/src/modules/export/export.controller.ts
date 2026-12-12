import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from "@nestjs/common";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.guard";
import { ExportService } from "./export.service";
import type { ExportResult } from "./export.service";

const ExportRequestSchema = z.object({
  workspace_id: z.guid(),
  export_format: z.enum(["csv", "json"]).default("csv"),
  filters: z
    .object({
      platform: z
        .enum([
          "youtube",
          "instagram",
          "tiktok",
          "twitter",
          "linkedin",
          "facebook",
        ])
        .optional(),
      date_from: z.iso.datetime().optional(),
      date_to: z.iso.datetime().optional(),
      creator_id: z.guid().optional(),
    })
    .optional(),
});

@Controller("export")
@UseGuards(AuthGuard)
export class ExportController {
  constructor(private readonly exportService: ExportService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  async exportData(
    @Body() rawBody: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<Omit<ExportResult, "data"> & { download_url?: string }> {
    const result = ExportRequestSchema.safeParse(rawBody);
    if (!result.success) {
      throw Object.assign(new Error("Validation failed"), {
        status: 400,
        details: z.flattenError(result.error),
      });
    }

    const { workspace_id, export_format, filters } = result.data;

    const exported = await this.exportService.exportPosts({
      workspace_id,
      user_id: user.id,
      export_format,
      filters,
    });

    // Return metadata without inline data (client downloads separately)
    const { data: _data, ...metadata } = exported;

    return metadata;
  }
}
