import { Module } from "@nestjs/common";
import { ScoringService } from "./scoring.service";
import { ScoringWorker } from "./scoring.worker";
import { ScoringController } from "./scoring.controller";

@Module({
  controllers: [ScoringController],
  providers: [ScoringService, ScoringWorker],
  exports: [ScoringService],
})
export class ScoringModule {}
