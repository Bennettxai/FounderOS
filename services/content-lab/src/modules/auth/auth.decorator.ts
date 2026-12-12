import { createParamDecorator, ExecutionContext } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import type { AuthenticatedUser } from "./auth.guard";

/**
 * Parameter decorator that extracts the authenticated user from the request.
 * Must be used on routes protected by AuthGuard.
 *
 * @example
 * async getProfile(@CurrentUser() user: AuthenticatedUser) { ... }
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedUser => {
    const request = ctx
      .switchToHttp()
      .getRequest<FastifyRequest & { user: AuthenticatedUser }>();
    return request.user;
  },
);

export const CurrentJwt = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const request = ctx.switchToHttp().getRequest<FastifyRequest>();
    const auth = request.headers.authorization ?? "";
    return auth.replace(/^Bearer\s+/i, "");
  },
);
