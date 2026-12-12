import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client, Pool } from "pg";

/**
 * Fork DB tests run against the local Postgres cluster (default
 * postgres://postgres@127.0.0.1:25432/postgres), in a fresh database built
 * from the Supabase shim, the CINTEL core fixture and the fos_ migrations.
 * Unreachable cluster: tests fail, not skip (LAB_TEST_SKIP_DB=1 skips them).
 */
const root = path.resolve(__dirname, "../..");
export const ADMIN_URL = process.env["LAB_TEST_DATABASE_URL"] ?? "postgres://postgres@127.0.0.1:25432/postgres";
export const SKIP_DB = process.env["LAB_TEST_SKIP_DB"] === "1";

export function urlFor(db: string, user?: string): string {
  const u = new URL(ADMIN_URL);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user;
    u.password = "fos_internal_test";
  }
  return u.toString();
}

export function fosMigrations(): string[] {
  const dir = path.join(root, "supabase/migrations");
  return readdirSync(dir).filter((f) => /^20261122\d+_fos_.*\.sql$/.test(f)).sort().map((f) => path.join(dir, f));
}

/** Builds database `name` from scratch and returns an admin pool and a fos_internal pool. */
export async function buildDb(name: string): Promise<{ admin: Pool; internal: Pool; close: () => Promise<void>; name: string }> {
  // Roles and default privileges are cluster-wide: test files build their
  // databases one at a time under an advisory lock.
  const lock = new Client({ connectionString: ADMIN_URL });
  await lock.connect();
  await lock.query(`SELECT pg_advisory_lock(7203205)`);
  try {
    await lock.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [name]);
    await lock.query(`DROP DATABASE IF EXISTS ${name}`);
    await lock.query(`CREATE DATABASE ${name}`);
    return await build(name);
  } finally {
    await lock.query(`SELECT pg_advisory_unlock(7203205)`).catch(() => undefined);
    await lock.end();
  }
}

async function build(name: string): Promise<{ admin: Pool; internal: Pool; close: () => Promise<void>; name: string }> {
  const admin = new Pool({ connectionString: urlFor(name), max: 4 });
  const files = [path.join(root, "test/db/supabase-shim.sql"), path.join(root, "test/db/cintel-core.sql"), ...fosMigrations()];
  for (const f of files) {
    const sql = readFileSync(f, "utf8");
    const cl = await admin.connect();
    try {
      await cl.query("BEGIN");
      await cl.query(sql);
      await cl.query("COMMIT");
    } catch (e) {
      await cl.query("ROLLBACK").catch(() => undefined);
      throw new Error(`${path.basename(f)}: ${(e as Error).message}`);
    } finally {
      cl.release();
    }
  }
  await admin.query(`ALTER ROLE fos_internal PASSWORD 'fos_internal_test'`);
  // The service owner user fos-bootstrap would create.
  await admin.query(`INSERT INTO auth.users (id, email) VALUES ('00000000-0000-0000-0000-00000000f05e', 'service-owner@founderos.invalid') ON CONFLICT DO NOTHING`);
  await admin.query(`INSERT INTO public.fos_settings (key, value) VALUES ('service_owner', '{"user_id":"00000000-0000-0000-0000-00000000f05e"}') ON CONFLICT (key) DO NOTHING`);
  const internal = new Pool({ connectionString: urlFor(name, "fos_internal"), max: 4 });
  return {
    admin,
    internal,
    name,
    close: async () => {
      await internal.end().catch(() => undefined);
      await admin.end().catch(() => undefined);
    },
  };
}
