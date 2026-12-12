// This Mac's files for Compute's Editor (W13-19, W13 §4.3): the file
// operations behind fos:local-fs:*, rooted at one folder (the FounderOS home
// folder). Plain Node, so the tests run without Electron.
//
// - Every path is relative to the root ("" is the root, "/" separators) and
//   is resolved with fs.realpath; anything that lands outside the root is
//   refused, so "..", absolute paths and symlinks out (a symlinked file or a
//   symlinked parent folder) all fail.
// - Text files up to 2 MB open; larger or binary files say so instead.
// - The etag is the file's size and the first 32 hex digits of the sha256 of
//   its bytes ("<size>-<hash>"). A save carries the etag it opened; when the
//   file changed underneath, the answer is file_changed with the current
//   etag and nothing is written. "new" creates a file that doesn't exist.
// - 2.1 has no delete.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FosLocalFsEntry, FosLocalFsRead, FosLocalFsWrite } from "../../preload/fos-types";

export const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_LIST = 2000;

export class LocalFsRefused extends Error {}

const OUTSIDE = "That path is outside the folder this editor can open.";

export function etagOf(bytes: Buffer): string {
  return `${bytes.length}-${crypto.createHash("sha256").update(bytes).digest("hex").slice(0, 32)}`;
}

function realRoot(root: string): string {
  try {
    return fs.realpathSync(root);
  } catch {
    throw new LocalFsRefused("The editor's folder doesn't exist.");
  }
}

function inside(rootReal: string, p: string): boolean {
  return p === rootReal || p.startsWith(rootReal + path.sep);
}

function checkRel(rel: unknown): string {
  if (typeof rel !== "string" || rel.length > 4096 || rel.includes("\0") || rel.includes("\\")) throw new LocalFsRefused(OUTSIDE);
  if (rel.startsWith("/") || path.isAbsolute(rel)) throw new LocalFsRefused(OUTSIDE);
  const parts = rel.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.some((s) => s === "..")) throw new LocalFsRefused(OUTSIDE);
  return parts.join("/");
}

// The real path of an existing entry under the root, or a refusal.
export function resolveExisting(root: string, rel: unknown): { real: string; rel: string; rootReal: string } {
  const rootReal = realRoot(root);
  const clean = checkRel(rel);
  let real: string;
  try {
    real = fs.realpathSync(path.join(rootReal, clean));
  } catch {
    throw new LocalFsRefused("That file or folder doesn't exist.");
  }
  if (!inside(rootReal, real)) throw new LocalFsRefused(OUTSIDE);
  return { real, rel: clean, rootReal };
}

// Where a write lands: the real path of the file when it exists, else the
// real path of its parent folder plus the new name. Either must be inside.
function resolveForWrite(root: string, rel: unknown): { target: string; exists: boolean } {
  const rootReal = realRoot(root);
  const clean = checkRel(rel);
  if (clean === "") throw new LocalFsRefused("Choose a file to save.");
  const joined = path.join(rootReal, clean);
  let st: fs.Stats | null = null;
  try {
    st = fs.lstatSync(joined);
  } catch {
    st = null;
  }
  if (st) {
    const real = fs.realpathSync(joined);
    if (!inside(rootReal, real)) throw new LocalFsRefused(OUTSIDE);
    if (fs.statSync(real).isDirectory()) throw new LocalFsRefused("That path is a folder.");
    return { target: real, exists: true };
  }
  let parent: string;
  try {
    parent = fs.realpathSync(path.dirname(joined));
  } catch {
    throw new LocalFsRefused("The folder for that file doesn't exist.");
  }
  if (!inside(rootReal, parent)) throw new LocalFsRefused(OUTSIDE);
  return { target: path.join(parent, path.basename(joined)), exists: false };
}

export function listDir(root: string, rel: unknown): { path: string; items: FosLocalFsEntry[] } {
  const r = resolveExisting(root, rel);
  if (!fs.statSync(r.real).isDirectory()) throw new LocalFsRefused("That path is a file, not a folder.");
  const items: FosLocalFsEntry[] = [];
  for (const d of fs.readdirSync(r.real, { withFileTypes: true }).slice(0, MAX_LIST)) {
    const childRel = r.rel ? `${r.rel}/${d.name}` : d.name;
    let isDir = d.isDirectory();
    let size = 0;
    try {
      const st = fs.statSync(path.join(r.real, d.name)); // follows a symlink; reading it is checked again
      isDir = st.isDirectory();
      size = st.isFile() ? st.size : 0;
    } catch {
      continue; // a broken link
    }
    items.push({ name: d.name, path: childRel, isDir, size });
  }
  items.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name)));
  return { path: r.rel, items };
}

function looksBinary(b: Buffer): boolean {
  if (b.subarray(0, 8000).includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(b);
    return false;
  } catch {
    return true;
  }
}

export function readText(root: string, rel: unknown): FosLocalFsRead {
  const r = resolveExisting(root, rel);
  const st = fs.statSync(r.real);
  if (st.isDirectory()) throw new LocalFsRefused("That path is a folder.");
  if (st.size > MAX_TEXT_BYTES) return { error: "too_large", size: st.size };
  const bytes = fs.readFileSync(r.real);
  if (bytes.length > MAX_TEXT_BYTES) return { error: "too_large", size: bytes.length };
  if (looksBinary(bytes)) return { error: "binary", size: bytes.length };
  return { text: bytes.toString("utf8"), etag: etagOf(bytes), size: bytes.length };
}

export function writeText(root: string, rel: unknown, text: unknown, etag: unknown): FosLocalFsWrite {
  if (typeof text !== "string") throw new LocalFsRefused("Only text can be saved here.");
  if (typeof etag !== "string" || etag.length === 0 || etag.length > 128) throw new LocalFsRefused("Save needs the version the file was opened at.");
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length > MAX_TEXT_BYTES) throw new LocalFsRefused("A file saved here is at most 2 MB.");
  const w = resolveForWrite(root, rel);
  if (w.exists) {
    const current = etagOf(fs.readFileSync(w.target));
    if (etag !== current) return { error: "file_changed", currentEtag: current };
  } else if (etag !== "new") {
    return { error: "file_changed", currentEtag: "" };
  }
  // "wx" for a new file, so a file that appeared since the check isn't
  // overwritten; the existing one is written in place (a symlink inside the
  // root keeps pointing where it did).
  fs.writeFileSync(w.target, bytes, { flag: w.exists ? "w" : "wx" });
  return { etag: etagOf(bytes), size: bytes.length };
}
