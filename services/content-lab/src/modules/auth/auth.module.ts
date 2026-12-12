import { Module } from "@nestjs/common";
import { AuthGuard } from "./auth.guard";
import { ServiceRoleGuard } from "./service-role.guard";

@Module({
  providers: [AuthGuard, ServiceRoleGuard],
  exports: [AuthGuard, ServiceRoleGuard],
})
export class AuthModule {}
