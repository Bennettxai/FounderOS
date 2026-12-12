/**
 * W12-16: the demo world's Content Lab part, imported into the fork for a
 * FounderOS demo workspace (W12 §3.7): the owned accounts and tracked
 * creators with their followers, and the posts with their metric reads.
 * Importing marks the CINTEL workspace as the demo workspace for good
 * (fos_mark_demo), so its providers resolve to the local ones from then on
 * (demo-workspace.ts). Running it again changes nothing.
 *
 *   npm run demo:import -- <founderos-workspace-id> <world.json>
 */
import { z } from "zod";
import { badRequest, notFound } from "./errors";
import { isUuid, type Tx, type WorkspaceTx } from "./workspace-tx";

const Platform = z.enum(["instagram", "tiktok", "youtube", "twitter", "linkedin", "facebook"]);
const Account = z.object({ platform: Platform, handle: z.string().min(1).max(200), label: z.string().max(200).nullable().optional(), followers: z.number().int().min(0).nullable().optional() });
const Read = z.object({ at: z.iso.datetime({ offset: true }), views: z.number().int().min(0), likes: z.number().int().min(0), comments: z.number().int().min(0), shares: z.number().int().min(0), saves: z.number().int().min(0).nullable().optional() });

export const DemoWorldIn = z.object({
  accounts: z.array(Account.extend({ kind: z.enum(["owned", "tracked", "watch"]) })).max(200),
  posts: z
    .array(
      z.object({
        platform: Platform,
        handle: z.string().min(1).max(200),
        url: z.url().max(2048),
        caption: z.string().max(5000),
        posted_at: z.iso.datetime({ offset: true }),
        reads: z.array(Read).min(1).max(60),
      }),
    )
    .max(5000),
});
export type DemoWorld = z.infer<typeof DemoWorldIn>;
export type DemoImport = { workspace: string; accounts: number; posts: number; reads: number };

const clean = (h: string) => h.trim().replace(/^@/, "").toLowerCase();

/** Imports world into the CINTEL workspace FounderOS linked to fosId, under its RLS. */
export async function importDemoWorld(tx: WorkspaceTx, fosId: string, body: unknown): Promise<DemoImport> {
  if (!isUuid(fosId)) throw badRequest("invalid", "The FounderOS workspace id must be a uuid.");
  const parsed = DemoWorldIn.safeParse(body ?? {});
  if (!parsed.success) throw badRequest("invalid", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
  const world = parsed.data;
  const ws = await tx.system(async (c) => (await c.query<{ id: string | null }>(`SELECT public.fos_workspace_for($1::uuid)::text AS id`, [fosId])).rows[0]?.id ?? null);
  if (!ws) throw notFound();
  await tx.system(async (c) => {
    if (!(await c.query<{ ok: boolean }>(`SELECT public.fos_mark_demo($1::uuid, $2::uuid) AS ok`, [ws, fosId])).rows[0]?.ok) throw notFound();
  });
  return tx.run(ws, async (c) => {
    const creators = new Map<string, string>();
    for (const a of world.accounts) creators.set(`${a.platform}:${clean(a.handle)}`, await upsertCreator(c, ws, a));
    let posts = 0;
    let reads = 0;
    for (const p of world.posts) {
      const creator = creators.get(`${p.platform}:${clean(p.handle)}`);
      if (!creator) throw badRequest("invalid", `${p.url}: ${p.handle} on ${p.platform} isn't one of the world's accounts.`);
      const last = p.reads[p.reads.length - 1]!;
      const r = await c.query<{ id: string }>(
        `INSERT INTO public.posts (workspace_id, creator_id, platform, post_url, caption, posted_at, scraped_at, views, likes, comments, shares, saves)
         VALUES ($1, $2, $3::public.platform_type, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         ON CONFLICT (workspace_id, post_url) DO UPDATE SET caption = EXCLUDED.caption
         RETURNING id`,
        [ws, creator, p.platform, p.url, p.caption, p.posted_at, last.at, last.views, last.likes, last.comments, last.shares, last.saves ?? null],
      );
      posts++;
      for (const m of p.reads) {
        const ins = await c.query(
          `INSERT INTO public.post_metrics (workspace_id, post_id, captured_at, age_h, read_kind, views, likes, comments, shares, saves)
           SELECT $1, $2, $3, extract(epoch FROM ($3::timestamptz - $4::timestamptz)) / 3600, 'sync', $5, $6, $7, $8, $9
           WHERE NOT EXISTS (SELECT 1 FROM public.post_metrics WHERE post_id = $2 AND captured_at = $3)`,
          [ws, r.rows[0]!.id, m.at, p.posted_at, m.views, m.likes, m.comments, m.shares, m.saves ?? null],
        );
        reads += ins.rowCount ?? 0;
      }
    }
    return { workspace: ws, accounts: creators.size, posts, reads };
  });
}

async function upsertCreator(c: Tx, ws: string, a: z.infer<typeof Account> & { kind: string }): Promise<string> {
  const handle = clean(a.handle);
  const r = await c.query<{ id: string }>(
    `INSERT INTO public.creators (workspace_id, name, handle, platform, lab_kind, lab_label, follower_count)
     VALUES ($1, $2, $2, $3::public.platform_type, $4, $5, $6)
     ON CONFLICT (workspace_id, handle, platform) DO UPDATE SET lab_kind = EXCLUDED.lab_kind, lab_label = EXCLUDED.lab_label,
       follower_count = coalesce(EXCLUDED.follower_count, public.creators.follower_count)
     RETURNING id`,
    [ws, handle, a.platform, a.kind, a.label ?? null, a.followers ?? null],
  );
  return r.rows[0]!.id;
}
