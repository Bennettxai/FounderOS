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
import { CreatorsService } from "./creators.service";
import type { FuzzyMatchResponse } from "./creators.service";

const FuzzyMatchRequestSchema = z.object({
  workspace_id: z.guid(),
  items: z
    .array(
      z.object({
        handle: z.string().min(1).max(200),
        name: z.string().max(500).default(""),
        platform: z.string().max(50).default(""),
        profile_url: z.string().max(1000).default(""),
      }),
    )
    .min(1)
    .max(500),
});

@Controller("creators")
@UseGuards(AuthGuard)
export class CreatorsController {
  constructor(private readonly creatorsService: CreatorsService) {}

  @Post("fuzzy-match")
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async fuzzyMatch(
    @Body() rawBody: unknown,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<FuzzyMatchResponse> {
    const result = FuzzyMatchRequestSchema.safeParse(rawBody);
    if (!result.success) {
      throw new BadRequestException(z.flattenError(result.error));
    }
    return this.creatorsService.fuzzyMatch(result.data, user.id);
  }
}
