// Ported from ParadevAI/Paradev at 0d1dedac,
// packages/shared/src/project-config/schema.ts, parse.ts, resolve.ts and
// v1.ts (MIT, Copyright (c) 2025-2026 Superset Inc.; full text in
// THIRD_PARTY_NOTICES.md).
// FounderOS changes: the zod schema is a hand-written checker with the same
// rules (strict tables, name pattern, port range, at most 13 previews), so
// no zod dependency; parse errors carry no text from the file (they may be
// shown or counted, never echoed); the `[mcp]` table is accepted and dropped,
// because it configures the harness, which FounderOS never touches (T §3.7);
// only the local environment is resolved (`.cloud` overrides are ignored).

import { parse as parseToml } from "smol-toml";

export const CONFIG_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;
export const MAX_PREVIEW_PORTS = 13;

export type CommandValue = string | string[];

export interface PhaseFields {
  run?: CommandValue;
  cwd?: string;
}
export interface Phase extends PhaseFields {
  cloud?: PhaseFields;
  local?: PhaseFields;
}
export interface TerminalFields {
  run?: CommandValue;
  default?: boolean;
  cwd?: string;
}
export interface Terminal extends TerminalFields {
  cloud?: TerminalFields;
  local?: TerminalFields;
}
export interface Port {
  default: number;
  label?: string;
  preview?: boolean;
}
export interface ProjectConfig {
  install?: Phase;
  setup?: Phase;
  archive?: Phase;
  terminals?: Record<string, Terminal>;
  ports?: Record<string, Port>;
}

export type ParseResult = { ok: true; config: ProjectConfig } | { ok: false; error: "parse_error" | "invalid" };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function command(v: unknown): v is CommandValue {
  return typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"));
}

function strict(o: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(o).every((k) => keys.includes(k));
}

function fields(o: unknown, keys: readonly string[], terminal: boolean): boolean {
  if (!isObj(o) || !strict(o, keys)) return false;
  if (o.run !== undefined && !command(o.run)) return false;
  if (o.cwd !== undefined && (typeof o.cwd !== "string" || o.cwd.trim() === "")) return false;
  if (terminal && o.default !== undefined && typeof o.default !== "boolean") return false;
  return true;
}

function phase(o: unknown, terminal: boolean): boolean {
  const own = terminal ? ["run", "default", "cwd"] : ["run", "cwd"];
  if (!fields(o, [...own, "cloud", "local"], terminal)) return false;
  const t = o as Record<string, unknown>;
  for (const env of ["cloud", "local"]) {
    if (t[env] !== undefined && !fields(t[env], own, terminal)) return false;
  }
  return true;
}

// The schema's rules, as projectConfigSchema had them.
export function checkProjectConfig(raw: unknown): ProjectConfig | null {
  if (!isObj(raw) || !strict(raw, ["install", "setup", "archive", "terminals", "ports", "mcp"])) return null;
  for (const p of ["install", "setup", "archive"]) {
    if (raw[p] !== undefined && !phase(raw[p], false)) return null;
  }
  if (raw.terminals !== undefined) {
    if (!isObj(raw.terminals)) return null;
    for (const [name, t] of Object.entries(raw.terminals)) {
      if (!CONFIG_NAME_PATTERN.test(name) || !phase(t, true)) return null;
    }
  }
  if (raw.ports !== undefined) {
    if (!isObj(raw.ports)) return null;
    let previews = 0;
    for (const [name, p] of Object.entries(raw.ports)) {
      if (!CONFIG_NAME_PATTERN.test(name) || !isObj(p) || !strict(p, ["default", "label", "preview"])) return null;
      if (!Number.isInteger(p.default) || (p.default as number) < 1 || (p.default as number) > 65535) return null;
      if (p.label !== undefined && typeof p.label !== "string") return null;
      if (p.preview !== undefined && typeof p.preview !== "boolean") return null;
      if (p.preview) previews++;
    }
    if (previews > MAX_PREVIEW_PORTS) return null;
  }
  // [mcp] is valid in the file and dropped here (T §3.7).
  const { mcp: _mcp, ...config } = raw;
  return config as ProjectConfig;
}

export function parseProjectConfig(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = parseToml(text);
  } catch {
    return { ok: false, error: "parse_error" };
  }
  const config = checkProjectConfig(raw);
  return config ? { ok: true, config } : { ok: false, error: "invalid" };
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((item): item is string => typeof item === "string");
  return strings.length > 0 ? strings : undefined;
}

// Translates a v1 config.json object into the v2 shape (Paradev's
// fromV1Json): setup -> [setup] (start -> [setup.cloud]), teardown ->
// [archive], run -> [terminals.dev] (default locally), ports ->
// [ports.p<number>] with preview.
export function fromV1Json(json: unknown): ProjectConfig {
  const source = isObj(json) ? json : {};
  const cwd = typeof source.cwd === "string" && source.cwd.trim().length > 0 ? source.cwd.trim() : undefined;
  const withCwd = <T extends object>(table: T) => (cwd ? { ...table, cwd } : table);
  const config: ProjectConfig = {};
  const setup = stringArray(source.setup);
  const start = stringArray(source.start);
  if (setup || start) config.setup = withCwd({ ...(setup && { run: setup }), cloud: { run: start ?? [] } });
  const teardown = stringArray(source.teardown);
  if (teardown) config.archive = withCwd({ run: teardown, cloud: { run: [] } });
  const run = stringArray(source.run);
  if (run) {
    config.terminals = { dev: withCwd({ run: run.length === 1 ? (run[0] as string) : run, default: true, cloud: { default: false } }) };
  }
  if (Array.isArray(source.ports)) {
    const ports = source.ports.filter((port): port is number => Number.isInteger(port) && port >= 1 && port <= 65535);
    if (ports.length > 0) config.ports = Object.fromEntries(ports.map((port) => [`p${port}`, { default: port, preview: true }]));
  }
  return config;
}

export interface ResolvedPhase {
  commands: string[];
  cwd?: string;
}
export interface ResolvedTerminal {
  name: string;
  commands: string[];
  default: boolean;
  cwd?: string;
}
export interface ResolvedPort {
  name: string;
  default: number;
  label: string;
  preview: boolean;
}
export interface ResolvedProjectConfig {
  install: ResolvedPhase;
  setup: ResolvedPhase;
  archive: ResolvedPhase;
  terminals: ResolvedTerminal[];
  ports: ResolvedPort[];
}

function toCommands(run: CommandValue | undefined): string[] {
  if (run === undefined) return [];
  return (Array.isArray(run) ? run : [run]).filter((c) => c.trim().length > 0);
}

// Fields of one table in the local environment: the table, then its
// [x.local] table. FounderOS resolves locally only; [x.cloud] is ignored.
function localFields<T extends PhaseFields | TerminalFields>(table: (T & { cloud?: T; local?: T }) | undefined): T | undefined {
  if (!table) return undefined;
  const { cloud: _cloud, local, ...shared } = table;
  return { ...shared, ...local } as T;
}

// Layers merge key by key; a value a later layer sets, arrays included,
// replaces the earlier one (Paradev's resolveProjectConfig).
export function resolveProjectConfig(base: ProjectConfig, local: ProjectConfig | null): ResolvedProjectConfig {
  const layers = local ? [base, local] : [base];
  const phaseOf = (name: "install" | "setup" | "archive"): ResolvedPhase => {
    const f: PhaseFields = Object.assign({}, ...layers.map((l) => localFields(l[name])));
    return { commands: toCommands(f.run), cwd: f.cwd };
  };
  const terminalNames = [...new Set(layers.flatMap((l) => Object.keys(l.terminals ?? {})))];
  const terminals = terminalNames.map((name) => {
    const f: TerminalFields = Object.assign({}, ...layers.map((l) => localFields(l.terminals?.[name])));
    return { name, commands: toCommands(f.run), default: f.default ?? false, cwd: f.cwd };
  });
  const portNames = [...new Set(layers.flatMap((l) => Object.keys(l.ports ?? {})))];
  const ports = portNames.flatMap((name) => {
    const port: Partial<Port> = Object.assign({}, ...layers.map((l) => l.ports?.[name]));
    if (port.default === undefined) return [];
    return [{ name, default: port.default, label: port.label ?? name, preview: port.preview ?? false }];
  });
  return { install: phaseOf("install"), setup: phaseOf("setup"), archive: phaseOf("archive"), terminals, ports };
}

// The terminal the Run button starts: the first default one with commands.
export function getDefaultTerminal(r: ResolvedProjectConfig): ResolvedTerminal | null {
  return r.terminals.find((t) => t.default && t.commands.length > 0) ?? null;
}
