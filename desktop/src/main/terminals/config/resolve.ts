// The config resolver (T-26, T §3.7): which repo config a project's scripts,
// terminals and ports come from, in this order, the first family found wins:
//   1. .paradev/config.toml (Paradev's schema, schema.ts), with
//      .paradev/config.local.toml over it;
//   2. .paradev/config.json, merged per key with config.local.json beside it;
//   3. .superset/config.json, merged the same way;
//   4. orca.yaml (scripts.setup, scripts.archive, defaultTabs), mapped by
//      Paradev's migrate-from-orca table;
//   5. .paradev/setup.sh, teardown.sh and run.sh.
// .paradev/ports.json adds port labels to any family. [mcp] and every
// .cloud override are ignored.
//
// It reads only through a ConfigReader, which refuses any file whose
// realpath isn't that exact config file inside the repo (so a config that is
// a symlink to .env, or out of the repo, is refused and never opened) and,
// for the importer, goes through S's read guard. This file opens nothing
// itself, so the importer can use it.

import yaml from "js-yaml";
import {
  fromV1Json,
  getDefaultTerminal,
  parseProjectConfig,
  resolveProjectConfig,
  type ProjectConfig,
  type ResolvedProjectConfig,
} from "./schema";

export type ConfigFamily = "paradev-toml" | "paradev-json" | "superset-json" | "orca" | "scripts" | "none";

export class ConfigRefused extends Error {
  constructor(readonly reason: "never_read" | "outside_repo" | "not_config" | "too_large") {
    super(reason);
  }
}

export interface ConfigReader {
  // The text of a file at a path relative to the repo root, or null when it
  // doesn't exist. Throws ConfigRefused instead of opening a refused file.
  read(rel: string): string | null;
}

// Every file the resolver may ask for: the reader opens nothing else.
export const CONFIG_FILES = [
  ".paradev/config.toml",
  ".paradev/config.local.toml",
  ".paradev/config.json",
  ".paradev/config.local.json",
  ".superset/config.json",
  ".superset/config.local.json",
  "orca.yaml",
  ".paradev/setup.sh",
  ".paradev/teardown.sh",
  ".paradev/run.sh",
  ".paradev/ports.json",
] as const;
export type ConfigFile = (typeof CONFIG_FILES)[number];

export type Phase = "setup" | "teardown" | "run";

export interface ScriptCommand {
  phase: Phase;
  command: string;
  file: ConfigFile; // where it came from, shown on the Set up sheet
  cwd?: string;
}

export interface ResolvedConfig {
  family: ConfigFamily;
  sources: ConfigFile[]; // file names only, in the order read
  commands: ScriptCommand[]; // every command, exactly, with its phase and file
  terminals: { name: string; commands: string[]; default: boolean; cwd?: string }[];
  ports: { name: string; port: number; label: string; preview: boolean }[];
  // Scripts from orca.yaml also get ORCA_ROOT_PATH and ORCA_WORKTREE_PATH.
  orcaEnv: boolean;
  problems: { file: ConfigFile; reason: "parse_error" | "invalid" | ConfigRefused["reason"] }[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function readSafe(reader: ConfigReader, file: ConfigFile, out: ResolvedConfig): string | null {
  try {
    return reader.read(file);
  } catch (e) {
    if (e instanceof ConfigRefused) {
      out.problems.push({ file, reason: e.reason });
      return null;
    }
    throw e;
  }
}

function slugName(title: string, taken: Set<string>): string {
  let base = title.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (!/^[a-z]/.test(base)) base = `tab_${base}`.replace(/_+$/, "");
  let name = base || "tab";
  for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
  taken.add(name);
  return name;
}

// Paradev's migrate-from-orca mapping: scripts.setup -> setup,
// scripts.archive -> teardown (archive), the first defaultTabs command ->
// the default terminal (Run), other tab commands -> named terminals.
// worktree.sharedDirectories and .worktreeinclude are not read.
export function fromOrcaYaml(doc: unknown): ProjectConfig | null {
  if (!isObj(doc)) return null;
  const config: ProjectConfig = {};
  const scripts = isObj(doc.scripts) ? doc.scripts : {};
  const block = (v: unknown) => (typeof v === "string" && v.trim() ? [v.replace(/\n+$/, "")] : undefined);
  const setup = block(scripts.setup);
  const archive = block(scripts.archive);
  if (setup) config.setup = { run: setup };
  if (archive) config.archive = { run: archive };
  if (Array.isArray(doc.defaultTabs)) {
    const taken = new Set<string>();
    let first = true;
    for (const tab of doc.defaultTabs) {
      if (!isObj(tab) || typeof tab.command !== "string" || !tab.command.trim()) continue;
      const name = slugName(typeof tab.title === "string" ? tab.title : "tab", taken);
      config.terminals = { ...config.terminals, [name]: { run: tab.command, default: first } };
      first = false;
    }
  }
  return config;
}

function mergeJson(base: string | null, local: string | null): unknown {
  const parse = (t: string | null) => {
    if (t === null) return {};
    const v = JSON.parse(t) as unknown;
    if (!isObj(v)) throw new Error("not an object");
    return v;
  };
  return { ...parse(base), ...parse(local) };
}

function fromScripts(reader: ConfigReader, out: ResolvedConfig): ProjectConfig | null {
  const files: [ConfigFile, "setup" | "archive" | "run"][] = [
    [".paradev/setup.sh", "setup"],
    [".paradev/teardown.sh", "archive"],
    [".paradev/run.sh", "run"],
  ];
  const config: ProjectConfig = {};
  let any = false;
  for (const [file, phase] of files) {
    if (readSafe(reader, file, out) === null) continue;
    out.sources.push(file);
    any = true;
    // The script runs as a file, so the command is its path, quoted.
    const cmd = `sh ./${file}`;
    if (phase === "run") config.terminals = { dev: { run: cmd, default: true } };
    else config[phase] = { run: [cmd] };
  }
  return any ? config : null;
}

export function resolveConfig(reader: ConfigReader): ResolvedConfig {
  const out: ResolvedConfig = { family: "none", sources: [], commands: [], terminals: [], ports: [], orcaEnv: false, problems: [] };
  let base: ProjectConfig | null = null;
  let local: ProjectConfig | null = null;
  const files: Record<string, ConfigFile> = {};

  const toml = readSafe(reader, ".paradev/config.toml", out);
  if (toml !== null) {
    out.family = "paradev-toml";
    out.sources.push(".paradev/config.toml");
    const r = parseProjectConfig(toml);
    if (r.ok) base = r.config;
    else out.problems.push({ file: ".paradev/config.toml", reason: r.error });
    const lt = readSafe(reader, ".paradev/config.local.toml", out);
    if (lt !== null) {
      out.sources.push(".paradev/config.local.toml");
      const l = parseProjectConfig(lt);
      if (l.ok) local = l.config;
      else out.problems.push({ file: ".paradev/config.local.toml", reason: l.error });
    }
    files.base = ".paradev/config.toml";
    files.local = ".paradev/config.local.toml";
  }
  for (const [dir, family] of [[".paradev", "paradev-json"], [".superset", "superset-json"]] as const) {
    if (out.family !== "none") break;
    const main = `${dir}/config.json` as ConfigFile;
    const loc = `${dir}/config.local.json` as ConfigFile;
    const m = readSafe(reader, main, out);
    if (m === null) continue;
    out.family = family;
    out.sources.push(main);
    const l = readSafe(reader, loc, out);
    if (l !== null) out.sources.push(loc);
    try {
      base = fromV1Json(mergeJson(m, l));
    } catch {
      out.problems.push({ file: main, reason: "parse_error" });
    }
    files.base = main;
    files.local = l !== null ? loc : main;
  }
  if (out.family === "none") {
    const o = readSafe(reader, "orca.yaml", out);
    if (o !== null) {
      out.family = "orca";
      out.orcaEnv = true;
      out.sources.push("orca.yaml");
      try {
        const doc = yaml.load(o, { schema: yaml.CORE_SCHEMA, json: true });
        base = fromOrcaYaml(doc);
        if (!base) out.problems.push({ file: "orca.yaml", reason: "invalid" });
      } catch {
        out.problems.push({ file: "orca.yaml", reason: "parse_error" });
      }
      files.base = "orca.yaml";
    }
  }
  if (out.family === "none") {
    base = fromScripts(reader, out);
    if (base) out.family = "scripts";
  }

  if (base) {
    const r: ResolvedProjectConfig = resolveProjectConfig(base, local);
    const file = (files.base ?? out.sources[0]) as ConfigFile;
    const add = (phase: Phase, cmds: string[], cwd?: string) => {
      for (const command of cmds) out.commands.push({ phase, command, file, ...(cwd ? { cwd } : {}) });
    };
    add("setup", r.install.commands, r.install.cwd);
    add("setup", r.setup.commands, r.setup.cwd);
    add("teardown", r.archive.commands, r.archive.cwd);
    const run = getDefaultTerminal(r);
    if (run) add("run", run.commands, run.cwd);
    out.terminals = r.terminals.map((t) => ({ name: t.name, commands: t.commands, default: t.default, ...(t.cwd ? { cwd: t.cwd } : {}) }));
    out.ports = r.ports.map((p) => ({ name: p.name, port: p.default, label: p.label, preview: p.preview }));
  }

  // .paradev/ports.json labels ports for any family.
  const pj = readSafe(reader, ".paradev/ports.json", out);
  if (pj !== null) {
    out.sources.push(".paradev/ports.json");
    try {
      const doc = JSON.parse(pj) as unknown;
      const list = isObj(doc) && Array.isArray(doc.ports) ? doc.ports : [];
      for (const p of list) {
        if (!isObj(p) || !Number.isInteger(p.port) || (p.port as number) < 1 || (p.port as number) > 65535 || typeof p.label !== "string") continue;
        const existing = out.ports.find((x) => x.port === p.port);
        if (existing) existing.label = p.label;
        else out.ports.push({ name: `p${p.port}`, port: p.port as number, label: p.label, preview: false });
      }
    } catch {
      out.problems.push({ file: ".paradev/ports.json", reason: "parse_error" });
    }
  }
  return out;
}
