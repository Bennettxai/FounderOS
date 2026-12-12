/**
 * fos-demo-import (W12-16): imports the demo world's Content Lab part into
 * the CINTEL workspace FounderOS linked to a demo workspace, and marks it as
 * the demo workspace for good (its providers then resolve to the local ones,
 * src/modules/internal/demo-world.ts and demo-workspace.ts). Idempotent.
 *
 * Usage: FOS_INTERNAL_DB_URL=... npx tsx scripts/fos-demo-import.ts <founderos-workspace-id> <world.json>
 * It prints the counts, never a key.
 */
import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { importDemoWorld } from "../src/modules/internal/demo-world";
import { WorkspaceTx } from "../src/modules/internal/workspace-tx";

async function main() {
  const [fos, file] = process.argv.slice(2);
  const url = process.env["FOS_INTERNAL_DB_URL"];
  if (!fos || !file || !url) throw new Error("usage: FOS_INTERNAL_DB_URL=... fos-demo-import <founderos-workspace-id> <world.json>");
  const pool = new Pool({ connectionString: url, max: 2 });
  try {
    const out = await importDemoWorld(new WorkspaceTx().usePool(pool), fos, JSON.parse(readFileSync(file, "utf8")));
    console.log(`imported ${out.accounts} accounts, ${out.posts} posts, ${out.reads} new reads into ${out.workspace}`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(`fos-demo-import: ${(e as Error).message}`);
  process.exit(1);
});
