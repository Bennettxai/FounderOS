#!/usr/bin/env node
// OptimalEngine live check (W06-49): the Brain's whole path through the Go
// server to a real engine, the way the page uses it.
//
//   health   GET /health, then /brain/state: live, with the engine's kind,
//            version and whether search is keyword only
//   ingest   POST /brain/ingest/text, a note carrying a unique marker
//   indexed  the ingest reaches `indexed` (or the check prints its real error)
//   search   /brain/search finds the marker within 10 s of `indexed`
//   files    /brain/nodes has the note's node, and its files list the note
//   read     /brain/read returns the note's content, marker included
//   ask      with a model key and FOS_LIVE_SPEND_OK=1: the answer cites the
//            note. Otherwise it never spends: Ask must answer 503
//            not_configured with its Set up link, or the spend gate refuses
//            without confirmation. On a stack whose FOS_FAKES has `llm`, the
//            stub model answers: the row reads `stub` (not ok, not a failure)
//            and says whether the engine's retrieval brought the note back
//   --all    also a file upload and a URL, each to indexed and found by search
//
// It writes one note (and with --all one file and one URL) into the signed-in
// workspace's brain. Run it against a scratch stack (scripts/fos/test-server.mjs
// --oe), or against your own stack only if a test note there is fine.
//
//   node scripts/fos/oe-live-check.mjs --url http://127.0.0.1:8850 --signup
//   FOS_CHECK_EMAIL=… FOS_CHECK_PASSWORD=… node scripts/fos/oe-live-check.mjs
//
// --url defaults to http://127.0.0.1:8801. --signup makes a fresh owner and
// workspace (a new install only; with FOS_CHECK_EMAIL and FOS_CHECK_PASSWORD
// it signs up that owner, or signs in as it on a later run). FOS_CHECK_WORKSPACE picks a workspace by id
// (default: the first). --json prints the rows as JSON too. Exit 1 on a FAIL.
// It prints no secrets: never a password, cookie or key.

import crypto from "node:crypto";
import http from "node:http";

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const BASE = (arg("--url") || process.env.FOS_CHECK_URL || "http://127.0.0.1:8801").replace(/\/+$/, "");
const API = `${BASE}/api/v1/fos`;
const SIGNUP = args.includes("--signup");
const ALL = args.includes("--all");
const JSON_OUT = args.includes("--json");
const SPEND_OK = process.env.FOS_LIVE_SPEND_OK === "1";
const SEARCH_WITHIN_MS = 10_000;
const INDEX_WITHIN_MS = Number(process.env.FOS_CHECK_INDEX_MS || 60_000);

const rows = [];
let failed = 0;
let stubbed = false;
function row(check, result, detail = "") {
  rows.push({ check, result, detail });
  if (result === "FAIL") failed++;
  console.log(`${check.padEnd(9)} ${result.padEnd(5)} ${detail}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const brief = (s, n = 240) => String(s ?? "").replace(/\s+/g, " ").slice(0, n);

// ---- a cookie jar and the API, as the web app calls it ----------------------
const jar = new Map();
let csrf = "";
let workspace = "";

function keepCookies(res) {
  const set = res.headers.getSetCookie?.() ?? [];
  for (const c of set) {
    const m = /^([^=]+)=([^;]*)/.exec(c);
    if (m) jar.set(m[1], m[2]);
  }
}
const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");

async function call(method, path, { body, form, raw } = {}) {
  const headers = { Accept: "application/json", Origin: BASE };
  if (jar.size) headers.Cookie = cookie();
  if (method !== "GET") headers["X-CSRF-Token"] = csrf;
  if (workspace) headers["X-Workspace-ID"] = workspace;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["Idempotency-Key"] = crypto.randomUUID();
  const res = await fetch(path.startsWith("http") ? path : `${API}${path}`, {
    method,
    headers,
    body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    signal: AbortSignal.timeout(60_000),
  });
  keepCookies(res);
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return raw ? { res, text, json } : { status: res.status, json, text };
}

const items = (j) => (Array.isArray(j) ? j : Array.isArray(j?.items) ? j.items : Array.isArray(j?.data) ? j.data : []);
// The API's errors are {error: {code, message, setup, ref}} (§6.3).
const apiErr = (r) => r.json?.error ?? r.json ?? {};
const errText = (r) => {
  const e = apiErr(r);
  return `HTTP ${r.status}${e.code ? ` ${e.code}` : ""}${e.message ? `: ${brief(e.message)}` : r.json ? "" : `: ${brief(r.text, 120)}`}`;
};

async function signIn() {
  const c = await call("GET", `${BASE}/api/v1/auth/csrf`);
  csrf = c.json?.csrf_token || jar.get("csrf_token") || "";
  if (!csrf) throw new Error(`no CSRF token from /api/v1/auth/csrf (${errText(c)})`);
  let email = process.env.FOS_CHECK_EMAIL;
  let password = process.env.FOS_CHECK_PASSWORD;
  if (SIGNUP) {
    // With FOS_CHECK_EMAIL and FOS_CHECK_PASSWORD set, a later run signs in
    // as the owner the first run made.
    email ||= `oe-check-${crypto.randomBytes(3).toString("hex")}@example.invalid`;
    password ||= `Oe-check-${crypto.randomBytes(12).toString("hex")}`;
    let r = await call("POST", `${BASE}/api/v1/auth/sign-up/email`, { body: { email, password, name: "OE live check" } });
    if (r.status >= 300 && process.env.FOS_CHECK_EMAIL) r = await call("POST", `${BASE}/api/v1/auth/sign-in/email`, { body: { email, password } });
    if (r.status >= 300) throw new Error(`sign-up failed (${errText(r)}); --signup needs a new install, or FOS_CHECK_EMAIL and FOS_CHECK_PASSWORD of the owner it made`);
  } else {
    if (!email || !password) throw new Error("set FOS_CHECK_EMAIL and FOS_CHECK_PASSWORD, or pass --signup on a new install");
    const r = await call("POST", `${BASE}/api/v1/auth/sign-in/email`, { body: { email, password } });
    if (r.status >= 300) throw new Error(`sign-in failed (${errText(r)})`);
  }
  if (![...jar.keys()].some((k) => /session/i.test(k))) throw new Error("signed in, but no session cookie came back");
  // A fresh CSRF token for the session.
  const c2 = await call("GET", `${BASE}/api/v1/auth/csrf`);
  csrf = c2.json?.csrf_token || jar.get("csrf_token") || csrf;
  const want = process.env.FOS_CHECK_WORKSPACE;
  const list = await call("GET", `${BASE}/api/v1/workspaces`);
  const all = items(list.json?.workspaces ?? list.json);
  workspace = want || all[0]?.id || "";
  if (!workspace && SIGNUP) {
    const w = await call("POST", `${BASE}/api/v1/workspaces`, { body: { name: "OE live check", slug: `oe-check-${crypto.randomBytes(3).toString("hex")}` } });
    workspace = w.json?.id || w.json?.workspace?.id || w.json?.data?.id || "";
  }
  if (!workspace) throw new Error(`no workspace to check (${errText(list)})`);
}

// ---- the checks ------------------------------------------------------------

async function waitIndexed(id, label) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < INDEX_WITHIN_MS) {
    const r = await call("GET", "/brain/ingests?limit=50");
    last = items(r.json).find((x) => x.id === id) ?? null;
    if (last?.status === "indexed") return { ok: true, ms: Date.now() - t0, ingest: last };
    if (last?.status === "failed") return { ok: false, detail: `${label} failed: ${last.error_code ?? ""} ${brief(last.error_message)}` };
    await sleep(500);
  }
  return { ok: false, detail: `${label} still ${last?.status ?? "missing"} after ${INDEX_WITHIN_MS / 1000} s` };
}

async function waitFound(marker) {
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < SEARCH_WITHIN_MS) {
    last = await call("GET", `/brain/search?q=${encodeURIComponent(marker)}&limit=10`);
    const hit = items(last.json?.results).find((h) => `${h.title} ${h.l0_abstract} ${h.uri}`.includes(marker)) ?? items(last.json?.results)[0];
    if (last.status === 200 && hit) return { ok: true, ms: Date.now() - t0, hit, keywordOnly: last.json.keyword_only };
    if (last.status !== 200) break;
    await sleep(500);
  }
  return { ok: false, detail: last ? (last.status === 200 ? `no result for the marker in ${SEARCH_WITHIN_MS / 1000} s` : errText(last)) : "no answer" };
}

async function main() {
  const h = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(5000) }).catch((e) => ({ status: 0, e }));
  if (h.status !== 200) {
    row("health", "FAIL", `${BASE}/health: ${h.status || h.e}`);
    return;
  }
  await signIn();
  const st = await call("GET", "/brain/state");
  const s = st.json ?? {};
  const engine = s.engine ? `engine ${s.engine.kind}${s.engine.version ? ` ${s.engine.version}` : ""}` : "no engine";
  const search = s.keyword_only ? "keyword search" : "hybrid search";
  if (st.status === 200 && s.state === "live") {
    row("health", "ok", `state live, ${engine}, ${search}${s.probe?.latency_ms_p50 != null ? `, probe ${s.probe.latency_ms_p50} ms` : ""}`);
  } else {
    row("health", "FAIL", st.status === 200 ? `state ${s.state}, ${engine}${s.error ? `: ${brief(s.error)}` : ""}` : errText(st));
    return;
  }
  if (s.engine?.kind === "fake") row("health", "FAIL", "the server uses the OptimalEngine fake (FOS_FAKES has oe): this is not a live engine");

  // Ingest a note with a unique marker.
  const marker = `oecheck${crypto.randomBytes(5).toString("hex")}`;
  const title = `OE live check ${marker}`;
  const text = `# ${title}\n\nThis note was written by scripts/fos/oe-live-check.mjs. The marker code is ${marker}. The check's favourite colour is ultramarine.`;
  const t0 = Date.now();
  const ing = await call("POST", "/brain/ingest/text", { body: { title, text } });
  if (ing.status !== 201 || !ing.json?.id) {
    row("ingest", "FAIL", errText(ing));
    return;
  }
  row("ingest", "ok", `text note ${ing.json.id} (${ing.json.status})`);
  const idx = await waitIndexed(ing.json.id, "the note");
  if (!idx.ok) {
    row("indexed", "FAIL", idx.detail);
    return;
  }
  row("indexed", "ok", `in ${((Date.now() - t0) / 1000).toFixed(1)} s, node ${idx.ingest.oe_node ?? "(none)"}`);

  const found = await waitFound(marker);
  if (found.ok) row("search", "ok", `found in ${(found.ms / 1000).toFixed(1)} s (${found.keywordOnly ? "keyword" : "hybrid"}): ${found.hit.uri}`);
  else row("search", "FAIL", found.detail);

  // The note as the engine serves it (its content, and the node it sits in).
  const rd = found.ok ? await call("GET", `/brain/read?uri=${encodeURIComponent(found.hit.uri)}&tier=full`) : null;

  // Files: the note's node (the one FounderOS sent, else where the engine put
  // it: a note sent without one lands in inbox), and the note in it.
  const nodes = await call("GET", "/brain/nodes");
  const node = idx.ingest.oe_node || rd?.json?.node || null;
  const nodeRow = items(nodes.json).find((n) => n.slug === node || n.id === node);
  if (nodes.status !== 200) row("files", "FAIL", `/brain/nodes: ${errText(nodes)}`);
  else if (!nodeRow) row("files", "FAIL", `the note's node ${node ?? "(unknown)"} is not in /brain/nodes (${items(nodes.json).map((n) => n.slug).join(", ") || "none"})`);
  else {
    const files = await call("GET", `/brain/nodes/${encodeURIComponent(nodeRow.slug)}/files`);
    const flat = [];
    const walk = (xs) => xs.forEach((f) => (flat.push(f), walk(f.children ?? [])));
    walk(items(files.json?.files ?? files.json));
    const uri = found.ok ? found.hit.uri : "";
    const f = flat.find((x) => !x.is_dir && ((uri && x.path === uri) || `${x.name} ${x.path}`.includes(marker)));
    if (files.status !== 200) row("files", "FAIL", `/brain/nodes/${nodeRow.slug}/files: ${errText(files)}`);
    else if (f) row("files", "ok", `under ${nodeRow.slug} ("${nodeRow.name}", ${nodeRow.signal_count} items): ${f.name}`);
    else row("files", "FAIL", `${flat.filter((x) => !x.is_dir).length} files under ${nodeRow.slug}, none is the note`);
  }

  // Read.
  if (!rd) row("read", "FAIL", "skipped: search found nothing to read");
  else if (rd.status === 200 && String(rd.json?.content ?? "").includes(marker)) row("read", "ok", `${rd.json.served_tier} tier, ${String(rd.json.content).length} chars, marker present`);
  else row("read", "FAIL", rd.status === 200 ? `content has no marker (${rd.json?.served_tier} tier: ${brief(rd.json?.content, 120)})` : errText(rd));

  // Ask. Confirmed only when spend is allowed (run rule 3).
  const ask = await call("POST", "/brain/asks", { body: { question: `What is the marker code in the note titled "${title}"?`, confirmed: SPEND_OK } });
  const ae = apiErr(ask);
  if (ask.status === 503 && ae.code === "not_configured") {
    row("ask", ae.setup ? "ok" : "FAIL", `503 not_configured${ae.setup ? `, Set up ${ae.setup}` : ", no Set up link"}: ${brief(ae.message)} (nothing spent)`);
  } else if ((ask.status === 412 || ask.status === 409) && !SPEND_OK) {
    row("ask", "ok", `the spend gate refused without confirmation: ${errText(ask)} (FOS_LIVE_SPEND_OK unset; nothing spent)`);
  } else if (ask.status === 201 || ask.status === 202 || ask.status === 200) {
    const id = ask.json?.ask_id;
    let a = null;
    for (let i = 0; i < 240; i++) {
      const g = await call("GET", `/brain/asks/${id}`);
      a = g.json;
      if (a && a.status && a.status !== "streaming" && a.status !== "queued" && a.status !== "running") break;
      await sleep(500);
    }
    const cited = (a?.sources ?? []).filter((src) => `${src.title} ${src.uri} ${src.l0_abstract}`.includes(marker) || (found.ok && src.uri === found.hit.uri));
    const usedNs = new Set(a?.used?.used ?? []);
    const stub = a?.model === "stub" || /^stub reply/i.test(a?.answer ?? "");
    if (stub) {
      // Not the spec's answer (503 not_configured), and not a real one: the
      // stack fakes the model. Only the engine's half is checked.
      stubbed = true;
      row("ask", cited.length ? "stub" : "FAIL", `the stub model answered, not a real model and not 503 not_configured (FOS_FAKES has llm); the engine's retrieval ${cited.length ? "brought the note back as a source" : "did not bring the note back"} (status ${a?.status})`);
    } else if (a?.status === "done") {
      const citesNote = cited.some((src) => usedNs.has(src.n));
      row("ask", citesNote && String(a.answer).includes(marker) ? "ok" : "FAIL", `${a.model ?? "model"} answered in ${a.elapsed_ms ?? "?"} ms; cites the note: ${citesNote ? "yes" : "no"}; marker in the answer: ${String(a.answer).includes(marker) ? "yes" : "no"}`);
    } else {
      row("ask", "FAIL", `status ${a?.status ?? "?"}${a?.error_code ? ` ${a.error_code}` : ""}${a?.error_message ? `: ${brief(a.error_message)}` : ""}`);
    }
  } else {
    row("ask", "FAIL", errText(ask));
  }

  if (ALL) await extra();
}

// --all: a file upload and a URL, each to indexed and found by search.
async function extra() {
  const fm = `oecheckfile${crypto.randomBytes(4).toString("hex")}`;
  const form = new FormData();
  form.append("files", new Blob([`# File check ${fm}\n\nUploaded by oe-live-check. Marker ${fm}.\n`], { type: "text/markdown" }), `oe-check-${fm}.md`);
  const up = await call("POST", "/brain/ingest/file", { form });
  const upItem = items(up.json)[0];
  if (up.status !== 201 || !upItem?.id) row("file", "FAIL", errText(up));
  else {
    const i = await waitIndexed(upItem.id, "the file");
    if (!i.ok) row("file", "FAIL", i.detail);
    else {
      const f = await waitFound(fm);
      row("file", f.ok ? "ok" : "FAIL", f.ok ? `indexed and found by search: ${f.hit.uri}` : `indexed, but search: ${f.detail}`);
    }
  }

  // A page served here, on loopback; FOS_CHECK_PUBLIC_URL tries a public one instead.
  const um = `oecheckurl${crypto.randomBytes(4).toString("hex")}`;
  let srv = null;
  let target = process.env.FOS_CHECK_PUBLIC_URL;
  if (!target) {
    srv = http.createServer((_q, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>URL check ${um}</title><h1>URL check ${um}</h1><p>Served by oe-live-check. Marker ${um}.</p>`);
    });
    await new Promise((r) => srv.listen(Number(process.env.FOS_CHECK_PAGE_PORT || 0), "127.0.0.1", r));
    target = `http://127.0.0.1:${srv.address().port}/page`;
  }
  try {
    const u = await call("POST", "/brain/ingest/url", { body: { url: target } });
    if (u.status !== 201 || !u.json?.id) row("url", "FAIL", `${target}: ${errText(u)}`);
    else {
      const i = await waitIndexed(u.json.id, "the URL");
      if (!i.ok) row("url", "FAIL", `${target}: ${i.detail}`);
      else if (srv) {
        const f = await waitFound(um);
        row("url", f.ok ? "ok" : "FAIL", f.ok ? `indexed and found by search: ${f.hit.uri}` : `indexed, but search: ${f.detail}`);
      } else row("url", "ok", `${target} indexed`);
    }
  } finally {
    srv?.close();
  }
}

main()
  .catch((e) => row("check", "FAIL", brief(e?.message ?? e, 400)))
  .finally(() => {
    if (JSON_OUT) console.log(JSON.stringify({ url: BASE, rows }, null, 2));
    const note = stubbed ? " Ask ran on the stub model (FOS_FAKES has llm), so it proved the engine's retrieval only." : "";
    console.log(failed ? `\n${failed} check(s) failed.${note}` : `\nAll checks passed.${note}`);
    process.exit(failed ? 1 : 0);
  });
