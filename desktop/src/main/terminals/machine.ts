// This Mac's own_machine row (Q-T-8, T §3.7). On the first Terminals open or
// the first import in a workspace, in local operator mode, Electron main
// registers this Mac through M06's existing route (POST
// /api/v1/fos/compute/machines, role general) and keeps the row's id per
// workspace in main, never in the renderer. The machine token the route
// returns is kept only encrypted with Electron's safeStorage, or dropped
// when encryption isn't available; Terminals never sends it.
//
// The id is what Electron main adds as X-FOS-Machine-ID (operator.ts) so Go
// serves this Mac's paths to this Mac only. A stored id is checked once per
// launch (GET /computers/{id}: still this workspace's own_machine and not
// gone); a removed one is registered again.

import fs from "node:fs";
import path from "node:path";
import { OPERATOR_HEADER, with429Retry, type HeadersLike } from "../operator/operator";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface MachineEntry {
  machineId: string;
  token?: string; // base64 of safeStorage's ciphertext
}

export interface MachineStore {
  get(workspace: string): MachineEntry | null;
  set(workspace: string, e: MachineEntry): void;
  remove(workspace: string): void;
}

// <dir>/machines.json, 0600 in a 0700 folder; a file anyone else can read,
// or a symlink, is ignored and replaced.
export function fileMachineStore(dir: string): MachineStore {
  const file = path.join(dir, "machines.json");
  const read = (): Record<string, MachineEntry> => {
    try {
      const st = fs.lstatSync(file);
      if (!st.isFile() || (st.mode & 0o077) !== 0) return {};
      const v = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) return {};
      const out: Record<string, MachineEntry> = {};
      for (const [ws, e] of Object.entries(v as Record<string, unknown>)) {
        const m = e as Partial<MachineEntry> | null;
        if (UUID.test(ws) && m && typeof m.machineId === "string" && UUID.test(m.machineId)) {
          out[ws] = { machineId: m.machineId, ...(typeof m.token === "string" ? { token: m.token } : {}) };
        }
      }
      return out;
    } catch {
      return {};
    }
  };
  const write = (all: Record<string, MachineEntry>) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(all), { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return {
    get: (ws) => read()[ws] ?? null,
    set: (ws, e) => write({ ...read(), [ws]: e }),
    remove: (ws) => {
      const all = read();
      delete all[ws];
      write(all);
    },
  };
}

type FetchLike = (
  url: string,
  init: { method?: string; headers: Record<string, string>; body?: string },
) => Promise<{ status: number; headers?: HeadersLike; json(): Promise<unknown> }>;

export interface MachineDeps {
  apiUrl: string;
  store: MachineStore;
  // The session cookie for the API (Electron's cookie jar); null when signed out.
  sessionCookie(): Promise<string | null>;
  fetch: FetchLike;
  hostname(): string;
  // safeStorage.encryptString as base64, or null when it isn't available.
  encrypt(token: string): string | null;
  // The CSRF token upstream's double-submit check wants on a POST (the
  // csrf_token cookie, fetched first when the jar has none); null when the
  // server gives none. Read before sessionCookie, so the cookie is in it.
  csrf?: () => Promise<string | null>;
  // This launch's operator secret, sent on the registration so Go skips
  // its per-IP count for it (security.RateLimitExempt; a cold page load
  // from loopback spends that count). Only main holds it.
  operatorSecret?: () => string | null;
  // with429Retry's clock, for tests.
  retry?: Parameters<typeof with429Retry>[1];
}

export class MachineRegistry {
  private verified = new Set<string>();
  private pending = new Map<string, Promise<string>>();

  constructor(private readonly d: MachineDeps) {}

  // The id main adds as X-FOS-Machine-ID; null until registered.
  idFor(workspace: string): string | null {
    return UUID.test(workspace) ? (this.d.store.get(workspace)?.machineId ?? null) : null;
  }

  // Registers this Mac in the workspace when it has no live row. The caller
  // has already checked local operator mode for this workspace.
  ensure(workspace: string): Promise<string> {
    if (!UUID.test(workspace)) return Promise.reject(new Error("No workspace is selected."));
    const running = this.pending.get(workspace);
    if (running) return running;
    const p = this.run(workspace).finally(() => this.pending.delete(workspace));
    this.pending.set(workspace, p);
    return p;
  }

  private async run(workspace: string): Promise<string> {
    const csrf = (await this.d.csrf?.().catch(() => null)) ?? null;
    const cookie = await this.d.sessionCookie();
    if (!cookie) throw new Error("Sign in to FounderOS first.");
    const base = this.d.apiUrl.replace(/\/+$/, "");
    const headers: Record<string, string> = { "content-type": "application/json", cookie, "x-workspace-id": workspace, ...(csrf ? { "x-csrf-token": csrf } : {}) };
    const stored = this.d.store.get(workspace);
    if (stored) {
      if (this.verified.has(workspace)) return stored.machineId;
      const r = await with429Retry(() => this.d.fetch(`${base}/api/v1/fos/compute/computers/${stored.machineId}`, { headers }), this.d.retry);
      if (r.status === 200) {
        const c = ((await r.json()) as { computer?: { kind?: string; status?: string } } | { kind?: string; status?: string }) ?? {};
        const comp = "computer" in c && c.computer ? c.computer : (c as { kind?: string; status?: string });
        if (comp.kind === "own_machine" && comp.status !== "gone") {
          this.verified.add(workspace);
          return stored.machineId;
        }
      } else if (r.status !== 404) {
        // The server couldn't say (down, a 5xx): keep the stored id for now.
        return stored.machineId;
      }
      this.d.store.remove(workspace);
    }
    const name = `${this.d.hostname().replace(/\.local$/, "").trim() || "This Mac"}`.slice(0, 60);
    const secret = this.d.operatorSecret?.() ?? null;
    const made = await with429Retry(
      () =>
        this.d.fetch(`${base}/api/v1/fos/compute/machines`, {
          method: "POST",
          headers: secret ? { ...headers, [OPERATOR_HEADER]: secret } : headers,
          body: JSON.stringify({ name, platform: "macos", role: "general" }),
        }),
      this.d.retry,
    );
    if (made.status !== 201) throw new Error("FounderOS couldn't register this Mac for Terminals.");
    const m = (await made.json()) as { computer?: { id?: string; kind?: string }; token?: string };
    const id = m.computer?.id ?? "";
    if (!UUID.test(id) || m.computer?.kind !== "own_machine") throw new Error("FounderOS answered without this Mac's id.");
    const token = typeof m.token === "string" && m.token ? this.d.encrypt(m.token) : null;
    this.d.store.set(workspace, { machineId: id, ...(token ? { token } : {}) });
    this.verified.add(workspace);
    return id;
  }
}

let current: MachineRegistry | null = null;

// The registry setupTerminals made; operator.ts's header reads it.
export function setMachineRegistry(r: MachineRegistry | null): void {
  current = r;
}

export function machineIdFor(workspace: string): string | null {
  return current?.idFor(workspace) ?? null;
}
