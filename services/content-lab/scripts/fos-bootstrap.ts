/**
 * fos-bootstrap (M03 §6.1, S02): run after `supabase start --workdir services/content-lab`.
 *  1. reads `supabase status -o env` (API URL, keys, DB URL);
 *  2. creates the service owner user (owner of every FounderOS CINTEL workspace)
 *     and records it in public.fos_settings;
 *  3. gives the fos_internal role a random password;
 *  4. writes .env (keeping any provider keys already there) with a fresh
 *     INTERNAL_API_KEY when none exists, and prints the two lines Go needs.
 * Usage: npx tsx scripts/fos-bootstrap.ts [--status-env <file>]  (the file
 * form lets it run without the CLI in tests). It never prints a key.
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

const root = path.resolve(__dirname, "..");

export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export function renderEnv(example: string, values: Record<string, string>): string {
  return example
    .split(/\r?\n/)
    .map((line) => {
      const m = line.match(/^([A-Z0-9_]+)=/);
      return m && values[m[1]] !== undefined ? `${m[1]}=${values[m[1]]}` : line;
    })
    .join("\n");
}

async function main() {
  const i = process.argv.indexOf("--status-env");
  const statusText = i > 0 ? readFileSync(process.argv[i + 1], "utf8") : execFileSync("supabase", ["status", "-o", "env", "--workdir", root], { encoding: "utf8" });
  const st = parseEnv(statusText);
  const dbUrl = st["DB_URL"] ?? "postgresql://postgres:postgres@127.0.0.1:54422/postgres";
  const envPath = path.join(root, ".env");
  const prev = existsSync(envPath) ? parseEnv(readFileSync(envPath, "utf8")) : {};
  const pw = randomBytes(18).toString("base64url");
  const c = new Client({ connectionString: dbUrl });
  await c.connect();
  const owner = await c.query<{ id: string }>(
    `INSERT INTO auth.users (id, email, aud, role, email_confirmed_at) VALUES (gen_random_uuid(), 'content-lab-owner@founderos.invalid', 'authenticated', 'authenticated', now())
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING id`,
  );
  await c.query(`INSERT INTO public.fos_settings (key, value) VALUES ('service_owner', jsonb_build_object('user_id', $1::text)) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [owner.rows[0].id]);
  await c.query(`ALTER ROLE fos_internal WITH LOGIN PASSWORD '${pw.replace(/'/g, "")}'`);
  await c.end();
  const u = new URL(dbUrl);
  u.username = "fos_internal";
  u.password = pw;
  const values: Record<string, string> = {
    ...prev,
    NODE_ENV: prev["NODE_ENV"] || "development",
    PORT: prev["PORT"] || "3001",
    CONTENT_LAB_HOST: prev["CONTENT_LAB_HOST"] || "127.0.0.1",
    FOS_MODE: "1",
    LAB_TZ: prev["LAB_TZ"] || "UTC",
    SUPABASE_URL: st["API_URL"] ?? "http://127.0.0.1:54421",
    SUPABASE_ANON_KEY: st["ANON_KEY"] ?? "",
    SUPABASE_SERVICE_ROLE_KEY: st["SERVICE_ROLE_KEY"] ?? "",
    DATABASE_URL: dbUrl,
    FOS_INTERNAL_DB_URL: u.toString(),
    INTERNAL_API_KEY: prev["INTERNAL_API_KEY"] && prev["INTERNAL_API_KEY"].length >= 32 ? prev["INTERNAL_API_KEY"] : randomBytes(32).toString("base64url"),
  };
  writeFileSync(envPath, renderEnv(readFileSync(path.join(root, ".env.example"), "utf8"), values), { mode: 0o600 });
  console.log("Wrote services/content-lab/.env. Set these in FounderOS's .env:");
  console.log("  CINTEL_URL=http://127.0.0.1:3001");
  console.log("  CINTEL_INTERNAL_KEY=<the INTERNAL_API_KEY in services/content-lab/.env>");
}

if (require.main === module) {
  main().catch((e) => {
    console.error(`fos-bootstrap failed: ${(e as Error).message}`);
    process.exit(1);
  });
}
