import { Controller, Get, Post, UseGuards } from "@nestjs/common";

declare class AuthGuard {}
declare class ServiceRoleGuard {}

@Controller("health")
export class HealthController {
  // ruleid: fos-ts-nest-route-without-guard
  @Get("deep")
  async deep() {
    return { ok: true };
  }

  // ok: fos-ts-nest-route-without-guard
  @Get("internal")
  @UseGuards(ServiceRoleGuard)
  internal() {
    return { ok: true };
  }
}

@Controller("creators")
@UseGuards(AuthGuard)
export class CreatorsController {
  // ok: fos-ts-nest-route-without-guard
  @Post()
  create() {
    return {};
  }
}

@UseGuards(ServiceRoleGuard)
@Controller("internal/v1")
export class InternalController {
  // ok: fos-ts-nest-route-without-guard
  @Get("workspaces")
  list() {
    return [];
  }
}
