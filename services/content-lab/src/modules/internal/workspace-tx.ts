import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Pool, type PoolClient } from "pg";

export type Tx = PoolClient;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID.test(s);

/**
 * The internal module's only database path (M03 §5.2, S03): node-postgres as
 * role fos_internal (NOBYPASSRLS), one transaction per call with
 * `SET LOCAL app.workspace_id`, so RLS guards every internal read and write.
 * The service-role Supabase client is never used here.
 */
@Injectable()
export class WorkspaceTx implements OnModuleDestroy {
  private pool: Pool | null = null;

  constructor(private readonly config?: ConfigService) {}

  /** Tests and scripts hand in their own pool. */
  usePool(pool: Pool): this {
    this.pool = pool;
    return this;
  }

  private get p(): Pool {
    if (!this.pool) {
      const url = this.config?.get<string>("FOS_INTERNAL_DB_URL");
      if (!url) throw Object.assign(new Error("FOS_INTERNAL_DB_URL is not set."), { status: 503, code: "not_configured" });
      this.pool = new Pool({ connectionString: url, max: 8 });
    }
    return this.pool;
  }

  async run<T>(workspaceId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!isUuid(workspaceId)) throw Object.assign(new Error("Not found."), { status: 404, code: "not_found" });
    const c = await this.p.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  /** No workspace set: only the definer functions (fos_ensure_workspace) answer. */
  async system<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const c = await this.p.connect();
    try {
      await c.query("BEGIN");
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (e) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  async ping(): Promise<boolean> {
    try {
      await this.p.query("SELECT 1");
      return true;
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end().catch(() => undefined);
  }
}
