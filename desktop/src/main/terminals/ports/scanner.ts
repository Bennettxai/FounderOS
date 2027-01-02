// SPDX-License-Identifier: MIT
// Ported from https://github.com/ParadevAI/Paradev at 0d1dedac,
//   packages/port-scanner/src/scanner.ts (and the polling and address
//   ranking from port-manager.ts)
// Copyright (c) 2025-2026 Superset Inc. MIT License (see THIRD_PARTY_NOTICES.md).
// FounderOS changes (T-28, T §3.8): macOS only (`lsof -nP -iTCP
// -sTCP:LISTEN` on the session's process tree; the Windows and Linux procfs
// paths are not ported); no system-wide scan, so a listener outside a
// session's tree is never seen; ports are labelled from the project config
// (`[ports.<name>]`, `.paradev/ports.json`); the poll is 2.5 s while a
// Terminals page or terminal window is visible and 10 s otherwise. It never
// allocates a port.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const EXEC_TIMEOUT_MS = 5_000;

export const SCAN_VISIBLE_MS = 2500;
export const SCAN_HIDDEN_MS = 10_000;

export interface PortInfo {
  port: number;
  pid: number;
  address: string;
  processName: string;
}

export interface ProcessTableEntry {
  pid: number;
  ppid: number;
}

/** A port as the Terminals page shows it. */
export interface DetectedPort extends PortInfo {
  sessionId: string;
  workspaceId: string | null;
  label: string | null;
  preview: boolean;
}

export async function readProcessTable(): Promise<ProcessTableEntry[]> {
  const { stdout } = await execFileAsync("ps", ["-A", "-o", "pid=,ppid="], { maxBuffer: 10 * 1024 * 1024, timeout: EXEC_TIMEOUT_MS });
  return parseProcessTable(stdout);
}

export function parseProcessTable(output: string): ProcessTableEntry[] {
  const table: ProcessTableEntry[] = [];
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s*$/);
    if (match?.[1] && match[2]) table.push({ pid: Number(match[1]), ppid: Number(match[2]) });
  }
  return table;
}

/** The process tree (root and descendants) of each root pid. Absent roots are left out. */
export function buildProcessTrees(table: ProcessTableEntry[], rootPids: number[]): Map<number, number[]> {
  const trees = new Map<number, number[]>();
  if (rootPids.length === 0) return trees;
  const childrenByPpid = new Map<number, number[]>();
  const alive = new Set<number>();
  for (const { pid, ppid } of table) {
    alive.add(pid);
    const siblings = childrenByPpid.get(ppid);
    if (siblings) siblings.push(pid);
    else childrenByPpid.set(ppid, [pid]);
  }
  for (const root of rootPids) {
    if (!alive.has(root)) continue;
    const pids: number[] = [];
    const seen = new Set<number>();
    const stack = [root];
    while (stack.length > 0) {
      const pid = stack.pop();
      if (pid === undefined || seen.has(pid)) continue;
      seen.add(pid);
      pids.push(pid);
      const children = childrenByPpid.get(pid);
      if (children) stack.push(...children);
    }
    trees.set(root, pids);
  }
  return trees;
}

/** lsof's output, parsed; only lines for `pids` are kept (defence in depth). */
export function parseLsof(output: string, pids: ReadonlySet<number>): PortInfo[] {
  const ports: PortInfo[] = [];
  for (const line of output.trim().split("\n").slice(1)) {
    if (!line.trim()) continue;
    // COMMAND PID USER FD TYPE DEVICE SIZE/OFF NODE NAME (LISTEN)
    const columns = line.split(/\s+/);
    const processName = columns[0];
    const pidStr = columns[1];
    const name = columns[columns.length - 2];
    if (columns.length < 10 || processName === undefined || pidStr === undefined || name === undefined) continue;
    const pid = Number.parseInt(pidStr, 10);
    if (!pids.has(pid)) continue;
    const match = name.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/);
    if (!match?.[3]) continue;
    const address = match[1] || match[2] || "*";
    const port = Number.parseInt(match[3], 10);
    if (port < 1 || port > 65535) continue;
    ports.push({ port, pid, address: address === "*" ? "0.0.0.0" : address, processName });
  }
  return ports;
}

export async function listeningPortsForPids(pids: number[]): Promise<PortInfo[]> {
  if (pids.length === 0) return [];
  try {
    const { stdout } = await execFileAsync("lsof", ["-a", "-p", pids.join(","), "-iTCP", "-sTCP:LISTEN", "-P", "-n"], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: EXEC_TIMEOUT_MS,
    });
    return parseLsof(stdout, new Set(pids));
  } catch (e) {
    // lsof exits 1 when nothing matches; its partial output still counts.
    const out = (e as { stdout?: string }).stdout;
    return typeof out === "string" ? parseLsof(out, new Set(pids)) : [];
  }
}

function addressRank(address: string): number {
  const a = address.toLowerCase();
  if (a === "127.0.0.1" || a === "localhost") return 0;
  if (a === "0.0.0.0" || a === "*") return 1;
  if (!a.includes(":")) return 2;
  if (a === "::1") return 3;
  if (a === "::") return 4;
  return 5;
}

/** Labels from the project config: `[ports.<name>]` and `.paradev/ports.json`. */
export interface PortLabel {
  port: number;
  label: string;
  preview?: boolean;
}

export interface ScanSession {
  sessionId: string;
  pid: number;
  workspaceId: string | null;
  labels?: PortLabel[];
}

/**
 * One scan: one ps, one lsof over every session's tree. A port appears once
 * (its best address), owned by the session whose tree holds the listener.
 */
export async function scanSessions(
  sessions: ScanSession[],
  io: { table: () => Promise<ProcessTableEntry[]>; lsof: (pids: number[]) => Promise<PortInfo[]> } = {
    table: readProcessTable,
    lsof: listeningPortsForPids,
  },
): Promise<DetectedPort[]> {
  if (sessions.length === 0) return [];
  const trees = buildProcessTrees(await io.table(), sessions.map((s) => s.pid));
  const owner = new Map<number, ScanSession>();
  for (const s of sessions) for (const pid of trees.get(s.pid) ?? []) if (!owner.has(pid)) owner.set(pid, s);
  if (owner.size === 0) return [];
  const found = await io.lsof([...owner.keys()]);
  const best = new Map<string, DetectedPort>();
  for (const p of found) {
    const s = owner.get(p.pid);
    if (!s) continue; // never a listener outside a session's tree
    const key = `${s.sessionId}:${p.port}`;
    const label = s.labels?.find((l) => l.port === p.port);
    const d: DetectedPort = { ...p, sessionId: s.sessionId, workspaceId: s.workspaceId, label: label?.label ?? null, preview: label?.preview ?? true };
    const prev = best.get(key);
    if (!prev || addressRank(d.address) < addressRank(prev.address)) best.set(key, d);
  }
  return [...best.values()].sort((a, b) => a.port - b.port);
}

/**
 * The poll: every 2.5 s while something visible shows ports, 10 s
 * otherwise. `onChange` gets the full list when it changes.
 */
export class PortPoller {
  private timer: NodeJS.Timeout | null = null;
  private visible = false;
  private last = "";
  private running = false;
  private generation = 0;
  constructor(
    private readonly sessions: () => ScanSession[],
    private readonly onChange: (ports: DetectedPort[]) => void,
    private readonly scan: (s: ScanSession[]) => Promise<DetectedPort[]> = (s) => scanSessions(s),
  ) {}
  setVisible(v: boolean): void {
    if (this.visible === v) return;
    this.visible = v;
    if (this.timer) this.schedule(0);
  }
  get intervalMs(): number {
    return this.visible ? SCAN_VISIBLE_MS : SCAN_HIDDEN_MS;
  }
  start(): void {
    if (!this.timer) this.schedule(0);
  }
  stop(): void {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  async tick(): Promise<DetectedPort[]> {
    if (this.running) return [];
    this.running = true;
    const generation = this.generation;
    try {
      const ports = await this.scan(this.sessions());
      // A scan that outlived stop() must not publish stale results.
      if (generation !== this.generation) return [];
      const sig = JSON.stringify(ports.map((p) => [p.sessionId, p.port, p.pid]));
      if (sig !== this.last) {
        this.last = sig;
        this.onChange(ports);
      }
      return ports;
    } catch {
      return [];
    } finally {
      this.running = false;
    }
  }
  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    const timer = setTimeout(() => {
      void this.tick().finally(() => {
        // stop(), start(), or setVisible() may have replaced this timer
        // while the scan was pending. Only its current owner may reschedule.
        if (this.timer === timer) this.schedule(this.intervalMs);
      });
    }, ms);
    this.timer = timer;
    timer.unref?.();
  }
}

/** `.paradev/ports.json`: `{ports: [{port, label}]}`. Bad entries are dropped. */
export function parsePortsJson(text: string): PortLabel[] {
  try {
    const v = JSON.parse(text) as { ports?: unknown };
    if (!Array.isArray(v.ports)) return [];
    return v.ports.flatMap((p) => {
      const o = p as { port?: unknown; label?: unknown };
      return typeof o.port === "number" && Number.isInteger(o.port) && o.port > 0 && o.port < 65536 && typeof o.label === "string"
        ? [{ port: o.port, label: o.label.slice(0, 80) }]
        : [];
    });
  } catch {
    return [];
  }
}
