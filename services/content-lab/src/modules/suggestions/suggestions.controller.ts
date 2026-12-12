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
import { SuggestionsService } from "./suggestions.service";
import type { SuggestionsResponse } from "./suggestions.service";

const NextActionRequestSchema = z.object({
  workspace_id: z.guid(),
});

@Controller("suggestions")
@UseGuards(AuthGuard)
export class SuggestionsController {
  constructor(private readonly suggestionsService: SuggestionsService) {}

  @Post("next-action")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 30, ttl: 60000 } })
  async suggestNextAction(
    @Body() rawBody: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<SuggestionsResponse> {
    const result = NextActionRequestSchema.safeParse(rawBody);
    if (!result.success) {
      throw new BadRequestException(z.flattenError(result.error));
    }
    return this.suggestionsService.getSuggestions(
      result.data.workspace_id,
      user.id,
    );
  }
}
