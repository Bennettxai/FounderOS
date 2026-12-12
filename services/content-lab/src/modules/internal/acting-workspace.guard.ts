import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import type { FastifyRequest } from "fastify";
import { LabHttpError } from "./errors";
import { isUuid, WorkspaceTx } from "./workspace-tx";

export type ActingRequest = FastifyRequest & { cintelWorkspace?: string; fosWorkspace?: string };

/**
 * W8, §5.2: after ServiceRoleGuard, the acting workspace must exist and its
 * settings.founderos_workspace_id must equal X-FOS-Workspace; anything else
 * is 404 (no existence leak). The lookup itself runs under RLS.
 */
@Injectable()
export class ActingWorkspaceGuard implements CanActivate {
  constructor(private readonly tx: WorkspaceTx) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<ActingRequest>();
    const acting = req.headers["x-acting-workspace"];
    const fos = req.headers["x-fos-workspace"];
    if (!isUuid(acting) || !isUuid(fos)) throw new LabHttpError(404, "not_found", "Not found.");
    const ok = await this.tx.run(acting, async (c) => {
      const r = await c.query<{ fos: string | null }>("SELECT settings ->> 'founderos_workspace_id' AS fos FROM public.workspaces WHERE id = $1", [acting]);
      return r.rows[0]?.fos === fos;
    });
    if (!ok) throw new LabHttpError(404, "not_found", "Not found.");
    req.cintelWorkspace = acting;
    req.fosWorkspace = fos;
    return true;
  }
}
