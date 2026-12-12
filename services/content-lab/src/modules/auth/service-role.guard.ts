import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { FastifyRequest } from "fastify";
import type { AppEnv } from "../../config/env.validation";

/**
 * Guard for internal service-to-service calls.
 * Validates the X-Internal-Key header using a timing-safe comparison
 * to prevent timing oracle attacks.
 *
 * If INTERNAL_API_KEY is not configured, all internal calls are rejected.
 */
@Injectable()
export class ServiceRoleGuard implements CanActivate {
  constructor(private readonly config: ConfigService<AppEnv, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const internalKey = this.config.get("INTERNAL_API_KEY", { infer: true });

    // If no key configured, reject all internal calls
    if (!internalKey) {
      throw new UnauthorizedException("Unauthorized");
    }

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const providedKey = request.headers["x-internal-key"];

    if (typeof providedKey !== "string") {
      throw new UnauthorizedException("Missing X-Internal-Key header");
    }

    if (!timingSafeEqual(internalKey, providedKey)) {
      throw new UnauthorizedException("Invalid internal API key");
    }

    return true;
  }
}

/**
 * Timing-safe string comparison using XOR over character codes.
 * Prevents timing oracle attacks by always running through all characters.
 */
function timingSafeEqual(a: string, b: string): boolean {
  // Always compare full length of `a` to prevent length leaks
  let result = 0;
  const len = Math.max(a.length, b.length);

  for (let i = 0; i < len; i++) {
    const charA = i < a.length ? a.charCodeAt(i) : 0;
    const charB = i < b.length ? b.charCodeAt(i) : 0;
    result |= charA ^ charB;
  }

  // Also check that lengths match — using bitwise OR to avoid early return
  result |= a.length ^ b.length;

  return result === 0;
}
