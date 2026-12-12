import {
  Controller,
  Post,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
  BadRequestException,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { z } from "zod";
import { AuthGuard } from "../auth/auth.guard";
import { CurrentUser } from "../auth/auth.decorator";
import type { AuthenticatedUser } from "../auth/auth.guard";
import { ImportService, ParseImportRequestSchema } from "./import.service";
import type { ParseImportResponse } from "./import.service";

@Controller("import")
@UseGuards(AuthGuard)
export class ImportController {
  constructor(private readonly importService: ImportService) {}

  @Post("parse")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async parseImport(
    @Body() rawBody: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<ParseImportResponse> {
    const result = ParseImportRequestSchema.safeParse(rawBody);
    if (!result.success) {
      throw new BadRequestException(z.flattenError(result.error));
    }
    return this.importService.parseImport(result.data, user.id);
  }
}
