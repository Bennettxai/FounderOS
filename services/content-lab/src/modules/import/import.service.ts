import { Injectable, Logger } from "@nestjs/common";
import { z } from "zod";

export const ParseImportRequestSchema = z.object({
  text: z.string().min(1).max(100000),
  workspace_id: z.guid(),
});

export type ParseImportRequest = z.infer<typeof ParseImportRequestSchema>;

export interface ParseImportResponse {
  creators: Array<{
    name: string;
    platform: string;
    handle: string;
    url: string;
    confidence: number;
  }>;
}

@Injectable()
export class ImportService {
  private readonly logger = new Logger(ImportService.name);

  async parseImport(
    _request: ParseImportRequest,
    _userId: string,
  ): Promise<ParseImportResponse> {
    this.logger.warn(
      "ImportService.parseImport is a stub — Sprint 07 CHARLIE will implement",
    );
    return { creators: [] };
  }
}
