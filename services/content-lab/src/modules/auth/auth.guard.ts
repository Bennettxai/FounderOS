import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { SupabaseService } from "../supabase/supabase.service";

export interface AuthenticatedUser {
  id: string;
  email: string | undefined;
  role: string;
  aud: string;
}

/**
 * JWT auth guard — verifies user JWTs via Supabase auth.getUser().
 * Attaches the authenticated user to request.user on success.
 *
 * Usage: @UseGuards(AuthGuard) on controller or individual routes.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly supabase: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<FastifyRequest & { user?: AuthenticatedUser }>();

    const token = this.extractBearerToken(request);
    if (!token) {
      throw new UnauthorizedException("Missing authentication token");
    }

    const client = this.supabase.getServiceRoleClient();
    const { data, error } = await client.auth.getUser(token);

    if (error || !data.user) {
      throw new UnauthorizedException("Invalid or expired token");
    }

    request.user = {
      id: data.user.id,
      email: data.user.email,
      role: data.user.role ?? "authenticated",
      aud: data.user.aud,
    };

    return true;
  }

  private extractBearerToken(request: FastifyRequest): string | null {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return null;
    }
    const token = authHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
}
