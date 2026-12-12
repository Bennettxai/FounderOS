import { Module } from "@nestjs/common";
import { ActingWorkspaceGuard } from "./acting-workspace.guard";
import { InternalController, InternalWorkspacesController } from "./internal.controller";
import { LabService } from "./lab.service";
import { WorkspaceTx } from "./workspace-tx";

/** The internal/v1 API Go calls (M03 §5.2, S04). */
@Module({
  controllers: [InternalWorkspacesController, InternalController],
  providers: [WorkspaceTx, LabService, ActingWorkspaceGuard],
  exports: [WorkspaceTx, LabService],
})
export class InternalModule {}
