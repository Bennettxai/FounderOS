/**
 * W12-16 (spec/v2/workstreams/W12-demo.md §3.2, §3.3): the fork's providers
 * resolve per workspace. A demo workspace (settings.founderos_demo, set once
 * by the world import, migration fos_10_demo) never reaches Apify, Gemini,
 * speech to text or the Radar's public sources: its runs go to a local Apify
 * that answers in this process, its analyses and transcripts are skipped,
 * and the free jobs leave it out.
 *
 * Go already resolves the `cintel` slug to its own fake for a demo scope, so
 * a demo workspace's requests don't come here; this is the fork holding the
 * same line by itself, in case one ever does.
 */
import type { WorkspaceTx, Tx } from "./workspace-tx";

/** The settings key that marks a CINTEL workspace as FounderOS's demo workspace. */
export const DEMO_SETTING = "founderos_demo";

/** Thrown by the demo workspace's local providers for anything outside this process. */
export class DemoEgressError extends Error {
  constructor(readonly url: string) {
    super("The demo workspace never calls an outside service.");
  }
}

/** Whether the transaction's acting workspace is the demo workspace (read under RLS). */
export async function isDemoWorkspace(c: Tx): Promise<boolean> {
  const r = await c.query<{ demo: boolean }>(
    `SELECT coalesce((settings ->> '${DEMO_SETTING}') = 'true', false) AS demo FROM public.workspaces WHERE id = public.fos_ws()`,
  );
  return r.rows[0]?.demo ?? false;
}

/** Every demo workspace, for the jobs that skip them. */
export async function demoWorkspaceIds(tx: WorkspaceTx): Promise<Set<string>> {
  return tx.system(async (c) => new Set((await c.query<{ id: string }>(`SELECT public.fos_demo_workspace_ids()::text AS id`)).rows.map((r) => r.id)));
}

/** ids without the demo workspaces. */
export async function withoutDemo(tx: WorkspaceTx, ids: readonly string[]): Promise<string[]> {
  const demo = await demoWorkspaceIds(tx);
  return ids.filter((id) => !demo.has(id));
}

/**
 * The demo workspace's Apify: a fetch that answers Apify's run API in this
 * process. A run starts, succeeds at no charge and returns no new items (the
 * workspace's posts are the world it was given); any other URL is refused.
 */
export function demoApifyFetch(): typeof fetch {
  let n = 0;
  const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
  const f = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/v2\/acts\/[^/]+\/runs/.test(url)) {
      n++;
      return ok({ data: { id: `local${n}`, defaultDatasetId: `local${n}`, status: "RUNNING" } });
    }
    const st = url.match(/\/v2\/actor-runs\/(local\d+)(\/abort)?$/);
    if (st) return ok({ data: { id: st[1], status: st[2] ? "ABORTED" : "SUCCEEDED", defaultDatasetId: st[1], usageTotalUsd: 0 } });
    if (/\/v2\/datasets\/local\d+\/items/.test(url)) return ok([]);
    throw new DemoEgressError(url);
  };
  return f as typeof fetch;
}
