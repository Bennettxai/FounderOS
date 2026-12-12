import { Controller, Get, UseGuards } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SupabaseService } from "../supabase/supabase.service";
import { ServiceRoleGuard } from "../auth/service-role.guard";
import type { AppEnv } from "../../config/env.validation";
import { Inject, Optional } from "@nestjs/common";
import { PG_BOSS_TOKEN, QUEUE_NAMES } from "../../config/constants";
import { checkCapabilities, type Caps } from "./capabilities";
import { WorkspaceTx } from "../internal/workspace-tx";

interface PublicHealthStatus {
  status: "ok" | "degraded" | "error";
  timestamp: string;
}

interface DetailedHealthStatus extends PublicHealthStatus {
  ok: boolean;
  version: string;
  source_sha: string;
  db: CheckResult;
  pgboss: CheckResult;
  queues: Record<string, { queued: number | null; active: number | null; failed_24h: number | null }>;
  capabilities: Caps;
  // M10's contentlab check reads `checks.<capability>.status` (connections/checks.go).
  checks: Record<string, CheckResult | { status: string; message?: string }>;
}

interface CheckResult {
  status: "ok" | "error";
  latencyMs?: number;
  error?: string;
}

@Controller("health")
export class HealthController {
  /** Swappable for tests: the capability checks' HTTP client. */
  static fetchImpl: typeof fetch = (...a) => fetch(...a);

  constructor(
    private readonly supabase: SupabaseService,
    private readonly config: ConfigService<AppEnv, true>,
    @Optional() private readonly tx?: WorkspaceTx,
    @Optional() @Inject(PG_BOSS_TOKEN) private readonly boss?: { getQueueSize?: (q: string) => Promise<number> },
  ) {}

  /** Public — returns only status + timestamp */
  @Get()
  async check(): Promise<PublicHealthStatus> {
    const [dbCheck, rsshubCheck] = await Promise.all([
      this.checkDatabase(),
      this.checkRssHub(),
    ]);

    const allOk = dbCheck.status === "ok" && rsshubCheck.status === "ok";
    const anyOk = dbCheck.status === "ok" || rsshubCheck.status === "ok";

    return {
      status: allOk ? "ok" : anyOk ? "degraded" : "error",
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Protected (X-Internal-Key). Extended for FounderOS (M03 §5.2): service
   * version and source sha, the database, pg-boss queue depths, and the
   * install keys' capability states. M10's contentlab connection reads it.
   */
  @Get("details")
  @UseGuards(ServiceRoleGuard)
  async details(): Promise<DetailedHealthStatus> {
    const env = (k: string) => (this.config.get(k as never) as unknown as string | undefined) || undefined;
    const [db, caps] = await Promise.all([
      this.tx ? this.tx.ping().then((ok) => (ok ? ({ status: "ok" } as CheckResult) : ({ status: "error", error: "database_error" } as CheckResult))) : this.checkDatabase(),
      checkCapabilities({ APIFY_TOKEN: env("APIFY_TOKEN"), GEMINI_API_KEY: env("GEMINI_API_KEY"), OPENAI_API_KEY: env("OPENAI_API_KEY"), LAB_STT_PROVIDER: env("LAB_STT_PROVIDER") }, HealthController.fetchImpl),
    ]);
    const queues: DetailedHealthStatus["queues"] = {};
    for (const q of Object.values(QUEUE_NAMES)) {
      let queued: number | null = null;
      try {
        queued = this.boss?.getQueueSize ? await this.boss.getQueueSize(q) : null;
      } catch {
        queued = null;
      }
      queues[q] = { queued, active: null, failed_24h: null };
    }
    const pgboss: CheckResult = this.boss ? { status: "ok" } : { status: "error", error: "pgboss_not_started" };
    const ok = db.status === "ok" && pgboss.status === "ok";
    const cap = (c: Caps[keyof Caps]) => ({ status: c.state === "live" ? "ok" : c.state === "error" ? "down" : "not_set_up", message: c.error ?? (c.state === "not_set_up" ? "Not set up on the Content Lab service." : undefined) });
    return {
      status: ok ? "ok" : "degraded",
      ok,
      timestamp: new Date().toISOString(),
      version: process.env["npm_package_version"] ?? "1.0.0",
      source_sha: process.env["FOS_SOURCE_SHA"] ?? "1b6e146+founderos",
      db,
      pgboss,
      queues,
      capabilities: caps,
      checks: { database: db, apify: cap(caps.apify), gemini: cap(caps.gemini), stt: cap(caps.stt) },
    };
  }

  private async checkDatabase(): Promise<CheckResult> {
    const start = Date.now();
    try {
      const client = this.supabase.getServiceRoleClient();
      const { error } = await client.from("workspaces").select("id").limit(1);

      if (error) {
        return { status: "error", error: "database_error" };
      }

      return { status: "ok", latencyMs: Date.now() - start };
    } catch {
      return { status: "error", error: "database_error" };
    }
  }

  private async checkRssHub(): Promise<CheckResult> {
    const start = Date.now();
    try {
      const rsshubUrl = this.config.get("RSSHUB_URL", { infer: true });
      // No public fallback: an unset RSSHUB_URL is "not set up", not rsshub.app.
      if (!rsshubUrl) return { status: "ok" };
      const response = await fetch(`${rsshubUrl}/healthz`, {
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) {
        return { status: "error", error: "rsshub_unavailable" };
      }

      return { status: "ok", latencyMs: Date.now() - start };
    } catch {
      return { status: "error", error: "rsshub_unavailable" };
    }
  }
}
