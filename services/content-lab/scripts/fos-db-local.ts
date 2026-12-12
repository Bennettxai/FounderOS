/**
 * The no-Docker path (M03 §6.11, decided 2026-11-23): builds the local
 * database fos_cintel_dev on the FounderOS Postgres cluster (default
 * 127.0.0.1:25432) from the Supabase shim, the CINTEL core fixture and every
 * fos_ migration, creates the service owner, and prints the two URLs the
 * service needs. CINTEL's own 112-file history does not replay from scratch
 * (UPSTREAM.md), so this is the only local database until a schema baseline
 * from the CINTEL project exists. Usage: npm run db:local
 */
import { buildDb } from "../test/db/harness";

async function main() {
  const db = await buildDb("fos_cintel_dev");
  const u = new URL(process.env["LAB_TEST_DATABASE_URL"] ?? "postgres://postgres@127.0.0.1:25432/postgres");
  u.pathname = "/fos_cintel_dev";
  const admin = u.toString();
  u.username = "fos_internal";
  u.password = "fos_internal_test";
  console.log("fos_cintel_dev is ready. In services/content-lab/.env:");
  console.log(`  DATABASE_URL=${admin}`);
  console.log(`  FOS_INTERNAL_DB_URL=${u.toString()}`);
  await db.close();
}

main().catch((e) => {
  console.error(`db:local failed: ${(e as Error).message}`);
  process.exit(1);
});
