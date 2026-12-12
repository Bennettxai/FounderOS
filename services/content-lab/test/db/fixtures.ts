import type { Pool } from "pg";

/** Makes a FounderOS-linked CINTEL workspace through the definer function (as the fos_internal role). */
export async function makeWorkspace(internal: Pool, name: string): Promise<{ ws: string; fos: string }> {
  const fos = crypto.randomUUID();
  const r = await internal.query<{ id: string }>(`SELECT public.fos_ensure_workspace($1::uuid, $2) AS id`, [fos, name]);
  return { ws: r.rows[0].id, fos };
}

/** A fake Apify: answers run start, run status (with usageTotalUsd) and dataset items. */
export function fakeApify(items: Record<string, unknown[] | ((input: Record<string, unknown>) => unknown[])>, usd = 0.012) {
  const calls: { url: string; body: unknown }[] = [];
  let n = 0;
  const datasets = new Map<string, unknown[]>();
  const f = async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
    const ok = (j: unknown) => new Response(JSON.stringify(j), { status: 200, headers: { "content-type": "application/json" } });
    const start = url.match(/\/v2\/acts\/([^/]+)\/runs/);
    if (start) {
      n++;
      const actor = decodeURIComponent(start[1]).replace("~", "/");
      const src = items[actor];
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      datasets.set(`ds${n}`, typeof src === "function" ? src(body) : (src ?? []));
      return ok({ data: { id: `run${n}`, defaultDatasetId: `ds${n}`, status: "RUNNING" } });
    }
    const st = url.match(/\/v2\/actor-runs\/(run\d+)$/);
    if (st) return ok({ data: { id: st[1], status: "SUCCEEDED", defaultDatasetId: `ds${st[1].slice(3)}`, usageTotalUsd: usd } });
    const ds = url.match(/\/v2\/datasets\/(ds\d+)\/items/);
    if (ds) return ok(datasets.get(ds[1]) ?? []);
    return new Response("not found", { status: 404 });
  };
  return { fetch: f as unknown as typeof fetch, calls };
}

export function igItems(handle: string, n: number, base: number) {
  const now = Date.now();
  return Array.from({ length: n }, (_, i) => ({
    shortCode: `${handle}${i}`, url: `https://www.instagram.com/p/${handle}${i}/`, caption: `Post ${i} about AI agents and automation`, type: "Video", videoUrl: `https://cdn.invalid/${handle}${i}.mp4`,
    videoViewCount: base * (i === 0 ? 5 : 1) + i * 37, likesCount: i === 3 ? -1 : 40 + i, commentsCount: 3, timestamp: new Date(now - (i + 2) * 36 * 3600_000).toISOString(), ownerFollowersCount: 12_000,
  }));
}
