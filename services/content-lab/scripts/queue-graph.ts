/**
 * W1 static check (M03 §6.3): every queue a worker consumes has a producer
 * (send, sendAfter or schedule), and every queue something sends to has a
 * consumer. Resolves QUEUE_NAMES.X, a file's `QUEUE_NAME = ...` /
 * `queueName = ...` constant, and string literals.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { QUEUE_NAMES } from "../src/config/constants";

const SRC = path.resolve(__dirname, "../src");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
  });
}

export function queueGraph(root = SRC): { consumers: Map<string, string[]>; producers: Map<string, string[]>; problems: string[] } {
  const consumers = new Map<string, string[]>();
  const producers = new Map<string, string[]>();
  const add = (m: Map<string, string[]>, q: string, f: string) => m.set(q, [...(m.get(q) ?? []), path.relative(root, f)]);
  const resolve = (expr: string, local: string | null): string | null => {
    expr = expr.trim();
    const c = expr.match(/^QUEUE_NAMES\.([A-Z_]+)$/);
    if (c) return (QUEUE_NAMES as Record<string, string>)[c[1]] ?? null;
    const lit = expr.match(/^["']([a-z0-9-]+)["']$/);
    if (lit) return lit[1];
    if ((expr === "QUEUE_NAME" || expr === "this.queueName" || expr === "queueName") && local) return local;
    return null;
  };
  for (const f of files(root)) {
    const s = readFileSync(f, "utf8").replace(/\/\/.*$/gm, "");
    const localM = s.match(/(?:QUEUE_NAME|queueName)\s*=\s*([^;\n]+)/);
    const local = localM ? resolve(localM[1].replace(/\s*\/\/.*$/, ""), null) : null;
    for (const m of s.matchAll(/\.work\(\s*([^,]+),/g)) {
      const q = resolve(m[1], local);
      if (q) add(consumers, q, f);
    }
    if (/class \w+ extends BaseWorker/.test(s) && local) add(consumers, local, f);
    for (const m of s.matchAll(/\.(?:send|sendAfter|schedule)\(\s*([^,)]+)[,)]/g)) {
      const q = resolve(m[1], local);
      if (q) add(producers, q, f);
    }
    // LAB_SCHEDULES-style tables: { queue: QUEUE_NAMES.X, cron: ... }
    for (const m of s.matchAll(/queue:\s*(QUEUE_NAMES\.[A-Z_]+)/g)) {
      const q = resolve(m[1], null);
      if (q && /\.schedule\(\s*s\.queue/.test(s)) add(producers, q, f);
    }
  }
  const problems: string[] = [];
  for (const q of consumers.keys()) if (!producers.has(q)) problems.push(`queue "${q}" has a consumer (${consumers.get(q)!.join(", ")}) and no producer`);
  for (const q of producers.keys()) if (!consumers.has(q)) problems.push(`queue "${q}" has a producer (${producers.get(q)!.join(", ")}) and no consumer`);
  return { consumers, producers, problems };
}

if (require.main === module) {
  const g = queueGraph();
  for (const q of [...new Set([...g.consumers.keys(), ...g.producers.keys()])].sort()) console.log(`${q}: consumers ${g.consumers.get(q)?.length ?? 0}, producers ${g.producers.get(q)?.length ?? 0}`);
  if (g.problems.length) {
    for (const p of g.problems) console.error(p);
    process.exit(1);
  }
}
