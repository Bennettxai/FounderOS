/**
 * Workspace Auth Guard — validates JWT AND workspace membership.
 *
 * Required headers:
 *   Authorization: Bearer <jwt>
 *   x-workspace-id: <uuid>
 *
 * On success, attaches to request:
 *   request['user'] = AuthenticatedUser
 *   request['workspaceId'] = string
 */
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
  UnauthorizedException,
} from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { SupabaseService } from "../../modules/supabase/supabase.service";
import type { AuthenticatedUser } from "../../modules/auth/auth.guard";

@Injectable()
export class WorkspaceAuthGuard implements CanActivate {
  private readonly logger = new Logger(WorkspaceAuthGuard.name);

  constructor(private readonly supabase: SupabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context
      .switchToHttp()
      .getRequest<
        FastifyRequest & { user?: AuthenticatedUser; workspaceId?: string }
      >();

    // 1. Extract Bearer token
    const token = this.extractBearerToken(request);
    if (!token) {
      throw new UnauthorizedException("Missing authentication token");
    }

    // 2. Verify JWT via Supabase
    const client = this.supabase.getServiceRoleClient();
    const { data, error } = await client.auth.getUser(token);

    if (error || !data.user) {
      this.logger.warn(`Auth failed: ${error?.message ?? "invalid token"}`);
      throw new UnauthorizedException("Invalid or expired token");
    }

    // 3. Read workspace ID header
    const workspaceId = request.headers["x-workspace-id"];
    if (!workspaceId || typeof workspaceId !== "string") {
      throw new UnauthorizedException("Missing x-workspace-id header");
    }

    // 4. Verify workspace membership
    const { data: membership } = await client
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", workspaceId)
      .eq("user_id", data.user.id)
      .maybeSingle();

    if (!membership) {
      this.logger.warn(
        `Workspace access denied: user ${data.user.id} not member of ${workspaceId}`,
      );
      throw new ForbiddenException("Not a member of this workspace");
    }

    // 5. Attach to request
    request.user = {
      id: data.user.id,
      email: data.user.email,
      role: data.user.role ?? "authenticated",
      aud: data.user.aud,
    };
    request.workspaceId = workspaceId;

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
