#!/usr/bin/env node
// The SEC-10 suite (W12 §3.17, W12-26, W01-SEC-10f).
//
//   node scripts/fos/demo/run-egress-suite.mjs            # the demo run: must record 0
//   node scripts/fos/demo/run-egress-suite.mjs --control  # the control: a real workspace, must record >= 1
//   node scripts/fos/demo/run-egress-suite.mjs --hold     # set up, print the suite's env, serve until Ctrl-C
//   node scripts/fos/demo/run-egress-suite.mjs --bare     # only the bare-install pass (8, below); with --hold, hold that one
//
// 1. Builds the server with -tags egressaudit (every non-loopback dial is
//    appended to $FOS_EGRESS_AUDIT).
// 2. Real-shaped canary keys for every service, FOS_FAKES unset, so a real
//    workspace would call out.
// 3. HTTP_PROXY, HTTPS_PROXY and ALL_PROXY at egress-proxy.mjs, NO_PROXY for
//    loopback, NODE_USE_ENV_PROXY=1 for the Content Lab fork; the proxy
//    records and refuses every connection.
// 4. Serves a production web build on loopback (a scratch folder, never
//    web/dist).
// 5. Signs up the owner, makes the real workspace, turns the demo workspace
//    on and waits for it to be ready.
// 6. Clears the proxy log and the audit, then runs
//    `npx playwright test -c playwright.demo.config.ts` with the browser on
//    the same proxy, against the demo workspace (or, with --control, the
//    real one).
// 7. Fails if the demo run recorded anything, or the control run nothing.
// 8. The bare pass (not with --control): the same again on a second server
//    (FOS_DEMO_SUITE_BARE_PORT, default the port after) with no service keys
//    at all, as the filming media pack's server runs, and only the crawl's
//    never-labelled and fills-every-module specs. The demo workspace reads
//    the same with or without the install's keys (master §12 CR28): the
//    keyed pass alone hid Home's "Cloud credits: Not configured", because
//    Usage asked the install, not the demo scope, whether MIOSA was set up.
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildWebInto, startTestServer } from "../test-server.mjs";
import { startEgressProxy } from "./egress-proxy.mjs";

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const CONTROL = process.argv.includes("--control");
const HOLD = process.argv.includes("--hold");
const BARE_ONLY = process.argv.includes("--bare") && !CONTROL;
const PORT = Number(process.env.FOS_DEMO_SUITE_PORT || 8874);
const BARE_PORT = Number(process.env.FOS_DEMO_SUITE_BARE_PORT || PORT + 1);
const work = fs.mkdtempSync(path.join(process.env.FOS_DEMO_SUITE_TMP || os.tmpdir(), "fos-sec10-"));
const say = (m) => console.log(`[sec10] ${m}`);

const CANARY = {
  ANTHROPIC_API_KEY: "sk-ant-canary-sec10-0000000000000000000000",
  FOS_MIOSA_API_KEY: "msk_canary_sec10_000000000000000000",
  MIOSA_BASE_URL: "https://api.miosa.ai/api/v1",
  OPTIMAL_ENGINE_URL: "https://oe.canary-sec10.dev",
  OPTIMAL_BOOTSTRAP_KEY: "oe-canary-sec10-000000000000",
  CINTEL_URL: "https://cintel.canary-sec10.dev",
  CINTEL_INTERNAL_KEY: "ck-canary-sec10-000000000000",
  STRIPE_SECRET_KEY: "sk_live_canarysec10000000000000000000",
  STRIPE_WEBHOOK_SECRET: "whsec_canarysec1000000000000",
  ZERNIO_API_KEY: "zk_canary_sec10_000000000000",
  APIFY_TOKEN: "apify_api_canarysec10000000000000",
  ATTIO_API_KEY: "attio-canary-sec10-000000000000",
  GHL_API_KEY: "ghl-canary-sec10-000000000000",
  TRAKYO_API_KEY: "trk-canary-sec10-000000000000",
};

// Web push keys, as `make fos-push-keys` makes them (a fresh P-256 pair per
// run): with them the install has push, as the packaged app does.
function vapid() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return { VAPID_PUBLIC_KEY: ecdh.getPublicKey().toString("base64url"), VAPID_PRIVATE_KEY: ecdh.getPrivateKey().toString("base64url"), VAPID_CONTACT: "mailto:owner@pinecrest.studio" };
}

async function serverBinary() {
  const out = path.join(work, "founderos-server-egressaudit");
  say("building the server with -tags egressaudit");
  await run("go", ["build", "-tags", "egressaudit", "-ldflags=-s -w", "-o", out, "./cmd/server"], {
    cwd: path.join(ROOT, "desktop", "backend-go"),
    timeout: 900_000,
    maxBuffer: 16 << 20,
  });
  return out;
}

// ---- the API, as the web app calls it ----
function client(base) {
  const jar = new Map();
  let csrf = "";
  let workspace = "";
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  async function call(method, p, body) {
    const headers = { Accept: "application/json", Origin: base };
    if (jar.size) headers.Cookie = cookie();
    if (method !== "GET") headers["X-CSRF-Token"] = csrf;
    if (workspace) headers["X-Workspace-ID"] = workspace;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await fetch(`${base}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const m = /^([^=]+)=([^;]*)/.exec(c);
      if (m) jar.set(m[1], m[2]);
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, json, text };
  }
  return {
    call,
    jar,
    setWorkspace: (w) => (workspace = w),
    async refreshCsrf() {
      const c = await call("GET", "/api/v1/auth/csrf");
      csrf = c.json?.csrf_token || jar.get("csrf_token") || csrf;
    },
  };
}

// RFC 6238 TOTP (SHA-1, 30 s, 6 digits), as an authenticator app computes it.
function totp(base32, at = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = "";
  for (const c of base32.replace(/\s+/g, "").toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, "0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = crypto.createHmac("sha1", key).update(counter).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1_000_000).padStart(6, "0");
}

async function setup(base) {
  const api = client(base);
  await api.refreshCsrf();
  const email = `owner-${crypto.randomBytes(3).toString("hex")}@pinecrest.studio`;
  const password = `Sec10-${crypto.randomBytes(12).toString("hex")}`;
  const up = await api.call("POST", "/api/v1/auth/sign-up/email", { email, password, name: "Suite Owner" });
  if (up.status >= 300) throw new Error(`sign-up: HTTP ${up.status} ${up.text.slice(0, 200)}`);
  await api.refreshCsrf();
  // W01-SEC-06b (D26): an owner sets up two-step sign-in before any
  // workspace route answers.
  const begin = await api.call("POST", "/api/v1/fos/account/mfa/totp", {});
  if (begin.status !== 200 || !begin.json?.secret) throw new Error(`start two-step sign-in: HTTP ${begin.status} ${begin.text.slice(0, 200)}`);
  const confirm = await api.call("POST", "/api/v1/fos/account/mfa/totp/confirm", { code: totp(begin.json.secret) });
  if (confirm.status !== 200) throw new Error(`confirm two-step sign-in: HTTP ${confirm.status} ${confirm.text.slice(0, 200)}`);
  await api.refreshCsrf();
  let list = await api.call("GET", "/api/v1/workspaces");
  const items = (j) => (Array.isArray(j) ? j : j?.workspaces ?? j?.items ?? j?.data ?? []);
  let real = items(list.json)[0]?.id;
  if (!real) {
    const w = await api.call("POST", "/api/v1/workspaces", { name: "Owner workspace", slug: `owner-${crypto.randomBytes(3).toString("hex")}` });
    real = w.json?.id || w.json?.workspace?.id || w.json?.data?.id;
  }
  if (!real) throw new Error(`no real workspace: ${list.text.slice(0, 200)}`);
  api.setWorkspace(real);
  let demo = null;
  if (!CONTROL) {
    const on = await api.call("PUT", "/api/v1/fos/settings/demo", { on: true });
    if (on.status !== 202) throw new Error(`turning the demo workspace on: HTTP ${on.status} ${on.text.slice(0, 300)}`);
    const until = Date.now() + 300_000;
    for (;;) {
      const st = await api.call("GET", "/api/v1/fos/settings/demo");
      if (st.json?.state === "ready") {
        demo = st.json.workspace.id;
        break;
      }
      if (st.json?.state === "failed" || Date.now() > until) throw new Error(`demo workspace: ${st.text.slice(0, 300)}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  if (process.env.FOS_DEMO_SUITE_PROBE && demo) {
    api.setWorkspace(demo);
    for (const p of process.env.FOS_DEMO_SUITE_PROBE.split(",")) {
      const r = await api.call("GET", p);
      say(`probe ${p}: ${r.status} ${r.text.slice(0, 600)}`);
    }
    api.setWorkspace(real);
  }
  const session = [...api.jar].map(([name, value]) => ({ name, value, domain: "127.0.0.1", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }));
  return { real, demo, session };
}

/**
 * One pass: a server, the workspace, the suite's browser run, the proxy and
 * audit counts. `bare` is an install with no service keys at all (web push
 * keys only, an install capability), as the filming media pack's server is:
 * the demo workspace must read the same there (master §12 CR28), so a state
 * that leans on the install's keys shows up.
 */
async function pass({ proxy, proxyEnv, webDir, bare }) {
  const label = bare ? "bare install" : CONTROL ? "control" : "demo";
  const audit = path.join(work, `audit-${bare ? "bare" : "keys"}.jsonl`);
  fs.writeFileSync(audit, "");
  let srv;
  try {
    srv = await startTestServer({
      port: bare ? BARE_PORT : PORT,
      webDir,
      prefix: `${process.env.FOS_TEST_DB_PREFIX || "fos_w12"}sec10${bare ? "bare" : ""}`,
      fakes: "",
      log: say,
      env: { ...(bare ? {} : CANARY), ...vapid(), ...proxyEnv, FOS_DEMO_WORKSPACE: "allow", FOS_EGRESS_AUDIT: audit, TOKEN_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64") },
    });
    const s = await setup(srv.url);
    say(`${label}: ${CONTROL ? "the real workspace" : "the demo workspace"} ${CONTROL ? s.real : s.demo} is ready`);
    const state = path.join(work, `state-${bare ? "bare" : "keys"}.json`);
    fs.writeFileSync(state, JSON.stringify({ cookies: s.session, origins: [] }));
    proxy.reset();
    fs.writeFileSync(audit, "");
    const env = {
      ...process.env,
      ...proxyEnv,
      FOS_DEMO_BASE_URL: srv.url,
      FOS_DEMO_WORKSPACE_ID: CONTROL ? s.real : s.demo,
      FOS_DEMO_STATE: state,
      FOS_DEMO_PROXY: proxy.url,
      FOS_DEMO_CONTROL: CONTROL ? "1" : "",
    };
    if (HOLD) {
      // For working on the specs: the same server, workspace and proxy,
      // held open; run playwright with these yourself.
      for (const k of ["FOS_DEMO_BASE_URL", "FOS_DEMO_WORKSPACE_ID", "FOS_DEMO_STATE", "FOS_DEMO_PROXY", "FOS_DEMO_CONTROL"]) console.log(`export ${k}=${JSON.stringify(env[k])}`);
      console.log(`export FOS_DEMO_PROXY_LOG=${JSON.stringify(path.join(work, "proxy.jsonl"))}`);
      say("holding; Ctrl-C stops the server and drops its database");
      await new Promise((resolve) => {
        process.once("SIGINT", resolve);
        process.once("SIGTERM", resolve);
      });
      return;
    }
    // The bare pass runs the crawl's read-only specs (no actions: they
    // prove egress, which the keyed pass covers).
    const args = bare
      ? ["playwright", "test", "-c", "playwright.demo.config.ts", "--workers=3", "--project=crawl", "--no-deps", "never-labelled.spec.ts", "fills-every-module.spec.ts"]
      : ["playwright", "test", "-c", "playwright.demo.config.ts", "--workers=3"];
    const code = await new Promise((resolve) => {
      const p = spawn("npx", args, { cwd: path.join(ROOT, "web"), env, stdio: "inherit" });
      p.on("exit", resolve);
    });
    // Background work finishing a request may dial a moment after it.
    await new Promise((r) => setTimeout(r, 2000));
    const all = proxy.entries();
    // The server also runs the owner's real workspace and install-level jobs;
    // their attempts are tagged real or install and are expected (they're
    // what the control run counts). Anything tagged demo, or untagged, fails.
    const other = (e) => e.scope.startsWith("real ") || e.scope === "install";
    const seen = CONTROL ? all : all.filter((e) => !other(e));
    const dials = fs.readFileSync(audit, "utf8").split("\n").filter(Boolean);
    say(`${label}: proxy records: ${all.length} (${all.length - seen.length} from the real workspace or the install, ${seen.length} counted); audit lines: ${dials.length}; playwright exit ${code}`);
    for (const e of seen.slice(0, 20)) say(`  proxy ${e.kind} ${e.target} scope=${e.scope || "(untagged)"}`);
    for (const l of dials.slice(0, 20)) say(`  dial ${l}`);
    if (CONTROL) {
      if (seen.length + dials.length === 0) throw new Error("control run recorded nothing: the detector didn't detect");
      say("control run: the detector detects");
    } else {
      if (seen.length + dials.length > 0) throw new Error(`${label}: the demo workspace reached outside this Mac`);
      if (code !== 0) throw new Error(`${label}: the demo suite failed (exit ${code})`);
      say(`${label}: 0 proxy records, empty audit`);
    }
  } finally {
    if (srv) await srv.stop();
  }
}

async function main() {
  const proxy = await startEgressProxy({ log: path.join(work, "proxy.jsonl") });
  const proxyEnv = { HTTP_PROXY: proxy.url, HTTPS_PROXY: proxy.url, ALL_PROXY: proxy.url, http_proxy: proxy.url, https_proxy: proxy.url, NO_PROXY: "127.0.0.1,localhost,::1", no_proxy: "127.0.0.1,localhost,::1", NODE_USE_ENV_PROXY: "1" };
  try {
    process.env.FOS_TEST_SERVER_BIN ||= await serverBinary();
    const webDir = await buildWebInto(path.join(work, "dist"), say);
    // --bare: only the bare pass. The control run has no bare pass (it
    // checks the detector, which needs the keys).
    if (!BARE_ONLY) await pass({ proxy, proxyEnv, webDir, bare: false });
    if (!CONTROL && !(HOLD && !BARE_ONLY)) await pass({ proxy, proxyEnv, webDir, bare: true });
  } finally {
    await proxy.stop();
    if (!process.env.FOS_DEMO_SUITE_KEEP) fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`[sec10] FAIL: ${e.message}`);
  process.exit(1);
});
