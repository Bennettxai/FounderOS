// The importer's way to a file is the ReadGuard it is handed (S-I-01).
// ruleid: fos-ts-importer-raw-fs
import fs from "node:fs";
// ruleid: fos-ts-importer-raw-fs
import { readFileSync } from "fs";
// ruleid: fos-ts-importer-raw-fs
import * as fsp from "node:fs/promises";
// ruleid: fos-ts-importer-raw-fs
import Database from "better-sqlite3";
// ruleid: fos-ts-importer-raw-fs
import { DatabaseSync } from "node:sqlite";
// ok: fos-ts-importer-raw-fs
import path from "node:path";
// ok: fos-ts-importer-raw-fs
import type { ReadGuard } from "./guard";
// ok: fos-ts-importer-raw-fs
import type { Stats } from "node:fs";
// ok: fos-ts-importer-raw-fs
import { FIXED_STATEMENTS } from "./sql";

export function pick(guard: ReadGuard, home: string) {
  // ruleid: fos-ts-importer-raw-fs
  const raw = require("fs");
  // ok: fos-ts-importer-raw-fs
  const bytes = guard.read("orca", path.join(home, "x.json"), 1 << 20);
  return { stats: null as Stats | null, fs, readFileSync, fsp, Database, DatabaseSync, raw, bytes, FIXED_STATEMENTS };
}

export async function late() {
  // ruleid: fos-ts-importer-raw-fs
  return import("node:fs");
}
