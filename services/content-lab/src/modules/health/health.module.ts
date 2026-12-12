import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller";
import { InternalModule } from "../internal/internal.module";

@Module({
  imports: [InternalModule],
  controllers: [HealthController],
})
export class HealthModule {}
