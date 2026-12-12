import { Controller, Get, Param, Post, Query, UseGuards } from "@nestjs/common";
import { AuthGuard } from "../auth/auth.guard";
import { ScoringService } from "./scoring.service";
import type { ScoreResult, TrendResult } from "./scoring.service";

@Controller("scoring")
@UseGuards(AuthGuard)
export class ScoringController {
  constructor(private readonly scoring: ScoringService) {}

  @Post("posts/:postId/recalculate")
  async recalculatePost(@Param("postId") postId: string): Promise<ScoreResult> {
    return this.scoring.recalculatePostScore(postId);
  }

  @Post("workspaces/:workspaceId/recalculate")
  async recalculateWorkspace(
    @Param("workspaceId") workspaceId: string,
  ): Promise<{ processed: number; workspace_id: string }> {
    const processed =
      await this.scoring.recalculateWorkspaceScores(workspaceId);
    return { processed, workspace_id: workspaceId };
  }

  @Get("workspaces/:workspaceId/trends")
  async getWorkspaceTrends(
    @Param("workspaceId") workspaceId: string,
    @Query("lookback_days") lookbackDays?: string,
  ): Promise<TrendResult> {
    const days = lookbackDays ? parseInt(lookbackDays, 10) : 7;
    return this.scoring.detectWorkspaceTrends(workspaceId, days);
  }
}
