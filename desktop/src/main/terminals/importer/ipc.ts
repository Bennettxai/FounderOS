// The importer's IPC (T-41, S I7, S-I-08): Electron main only, local
// operator mode only, behind the sender check every fos:* handler has
// (ipc/sender.ts). The renderer gets a K10 Preview and rows to tick, as
// plain data, never a file, a path handle or a database; commit sends back
// only row ids, and main builds the K10 body from the records it kept.
// Telemetry and logs get counts per source and reason, never a path or name.

import type { SenderEventLike, TrustedIpc } from "../../ipc/sender";
import type { GitRunner } from "../git";
import { GUARD_MISSING, type ReadGuard } from "./guard";
import { buildPreview, commitBody, telemetryCounts, type ExecResult, type ImportPreview, type ImportRow, type ImportSourceFlag } from "./preview";
import type { Preview } from "./records";

export const IMPORT_PREVIEW = "fos:import:preview";
export const IMPORT_COMMIT = "fos:import:commit";

export const NOT_OPERATOR = "Importing from other tools runs only in the FounderOS app on this Mac, for its install operator.";
export const NO_MACHINE = "This Mac isn't registered yet. Open Terminals once to set it up, then import.";

export interface ImportIpcDeps {
  isOperator(event: SenderEventLike, workspace: string | null): Promise<boolean>;
  // S's read guard and bypass list; null until S-I-01 and S-H-04 land.
  guard(): ReadGuard | null;
  isBypassFlag(): ((arg: string) => boolean) | null;
  machineId(workspace: string): Promise<string | null>;
  home(): string;
  git: GitRunner;
  exec(bin: string, args: string[], timeoutMs: number): Promise<ExecResult>;
  sources(): ImportSourceFlag[];
  // POST to Go with the operator and machine headers (Electron main's own request).
  post(workspace: string, path: string, body: unknown): Promise<{ status: number; json: unknown }>;
  telemetry(event: "terminals.import.preview" | "terminals.import.commit", counts: Record<string, unknown>): void;
}

export interface PreviewAnswer {
  preview: Preview;
  rows: ImportRow[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function workspaceOf(raw: unknown): string | null {
  const w = raw && typeof raw === "object" ? (raw as { workspace?: unknown }).workspace : undefined;
  return typeof w === "string" && UUID.test(w) ? w : null;
}

// FOS_IMPORT_SOURCES: paradev, orca and detector, comma-separated (default all).
export function importSources(raw: string | undefined): ImportSourceFlag[] {
  const all: ImportSourceFlag[] = ["paradev", "orca", "detector"];
  if (!raw?.trim()) return all;
  return all.filter((s) => raw.split(",").map((x) => x.trim()).includes(s));
}

export function registerImportIpc(ipc: TrustedIpc, deps: ImportIpcDeps): void {
  // The last preview per window: commit uses main's own records.
  const kept = new Map<number, { workspace: string; machine: string; p: ImportPreview }>();
  const senderId = (e: SenderEventLike) => (e.sender as unknown as { id?: number }).id ?? -1;

  const gate = async (event: SenderEventLike, raw: unknown) => {
    const workspace = workspaceOf(raw);
    if (!workspace || !(await deps.isOperator(event, workspace))) throw new Error(NOT_OPERATOR);
    const guard = deps.guard();
    const isBypassFlag = deps.isBypassFlag();
    if (!guard || !isBypassFlag) throw new Error(GUARD_MISSING);
    const machine = await deps.machineId(workspace);
    if (!machine) throw new Error(NO_MACHINE);
    return { workspace, guard, isBypassFlag, machine };
  };

  ipc.handle(IMPORT_PREVIEW, async (event, raw) => {
    const g = await gate(event, raw);
    const p = await buildPreview({
      guard: g.guard,
      git: deps.git,
      home: deps.home(),
      machineId: g.machine,
      isBypassFlag: g.isBypassFlag,
      exec: deps.exec,
      sources: deps.sources(),
    });
    kept.set(senderId(event), { workspace: g.workspace, machine: g.machine, p });
    deps.telemetry("terminals.import.preview", telemetryCounts(p.preview));
    // Plain data only, copied so nothing of main's objects crosses.
    const answer: PreviewAnswer = JSON.parse(JSON.stringify({ preview: p.preview, rows: p.rows }));
    return answer;
  });

  ipc.handle(IMPORT_COMMIT, async (event, raw) => {
    const g = await gate(event, raw);
    const ids = raw && typeof raw === "object" ? (raw as { rowIds?: unknown }).rowIds : undefined;
    if (!Array.isArray(ids) || ids.length > 10_000 || !ids.every((x) => typeof x === "string" && UUID.test(x))) {
      throw new Error("Pick the rows to import.");
    }
    const k = kept.get(senderId(event));
    if (!k || k.workspace !== g.workspace || k.machine !== g.machine) throw new Error("Preview the import again, then save.");
    const known = new Set(k.p.rows.map((r) => r.id));
    if (!ids.every((id) => known.has(id))) throw new Error("Preview the import again, then save.");
    const body = commitBody(k.p, ids as string[], g.machine);
    const res = await deps.post(g.workspace, "/api/v1/fos/terminals/import", body);
    if (res.status !== 200) throw new Error("The import couldn't be saved.");
    // CR82: restored counts projects the owner had removed from Terminals
    // that this import brought back, apart from added and updated.
    const out = res.json as { created?: Record<string, number>; updated?: Record<string, number>; restored?: Record<string, number>; skipped?: unknown[] };
    const counts = { created: out.created ?? {}, updated: out.updated ?? {}, restored: out.restored ?? {}, skipped: Array.isArray(out.skipped) ? out.skipped.length : 0 };
    deps.telemetry("terminals.import.commit", counts);
    kept.delete(senderId(event));
    return counts;
  });
}
