// SPEC X02 / X05: no "BusinessOS" or "MIOSA" text a user can see in the
// desktop app (Apache 2.0 grants no trademark rights).
//
// Scans every source file under desktop/src, plus the packaging metadata a
// user sees (app name, bundle id, permission prompts, installer entries).
// Comment lines are skipped: they are not user visible. Test files are
// skipped: they never ship. Anything else that matches must be listed in
// ALLOWED with the reason it stays.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

const desktopDir = path.resolve(__dirname, "..");
const BRAND = /business\s?os|miosa/i;

// Internal identifiers that stay, and why. Each entry must still match
// something, so the list cannot go stale.
const ALLOWED: { file: string; text: string; reason: string }[] = [
  {
    file: "src/main/database/migrations/001_initial.sql",
    text: "'businessos'",
    reason:
      "local SQLite schema value for calendar events created in-app (CHECK constraint); the Go backend sync uses the same value, so renaming needs a matched migration on both sides",
  },
  {
    file: "src/main/canopy/manager.ts",
    text: 'MIOSA_API_URL: ""',
    reason: "the environment variable Canopy's release reads (W13 §4.4); set empty so Canopy can't make billable sandboxes outside FounderOS's spend gate. Never shown to a user",
  },
  {
    file: "src/main/canopy/manager.ts",
    text: 'MIOSA_API_KEY: ""',
    reason: "the same, for the key Canopy's release reads",
  },
];

// Packaging metadata and release scripts that have no exceptions (X32: no
// Miosa-osa or BusinessOS publisher, update URL or app name).
const METADATA_FILES = [
  "package.json",
  "forge.config.ts",
  "resources/Info.plist",
  "resources/linux/desktop.ejs",
  "scripts/build-backend.sh",
  "scripts/stage-engine.sh",
  "scripts/generate-icons.js",
  "scripts/generate-updater-metadata.mjs",
  "scripts/upload-updater-metadata.mjs",
  "scripts/mac-signing.ts",
  "scripts/package-resources.ts",
];

const TEXT_EXTENSIONS = new Set([
  ".sh",
  ".ts",
  ".js",
  ".cjs",
  ".mjs",
  ".html",
  ".css",
  ".json",
  ".sql",
  ".md",
  ".txt",
  ".plist",
  ".ejs",
]);

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return [full];
  });
}

// Removes comment text so only code and strings remain. Line-based on
// purpose: a `//` only starts a comment after whitespace or at the start of a
// line, so URLs such as "https://..." are kept.
function stripComment(line: string, ext: string): string {
  const trimmed = line.trim();
  if (ext === ".sql") return trimmed.startsWith("--") ? "" : line.replace(/\s--\s.*$/, "");
  if (ext === ".sh") return trimmed.startsWith("#") ? "" : line;
  if (ext === ".html" || ext === ".plist" || ext === ".ejs") {
    return line.replace(/<!--.*?-->/g, "");
  }
  if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) {
    return "";
  }
  return line.replace(/(^|\s)\/\/.*$/, "").replace(/\/\*.*?\*\//g, "");
}

interface Hit {
  file: string;
  line: number;
  text: string;
}

function scan(files: string[]): Hit[] {
  const hits: Hit[] = [];
  for (const full of files) {
    const ext = path.extname(full).toLowerCase();
    if (!TEXT_EXTENSIONS.has(ext)) continue;
    const rel = path.relative(desktopDir, full).split(path.sep).join("/");
    fs.readFileSync(full, "utf8")
      .split("\n")
      .forEach((raw, index) => {
        const code = stripComment(raw, ext);
        if (BRAND.test(code)) hits.push({ file: rel, line: index + 1, text: raw.trim() });
      });
  }
  return hits;
}

const sourceFiles = walk(path.join(desktopDir, "src")).filter(
  (file) => !/\.test\.[cm]?[jt]s$/.test(file),
);

test("desktop/src has no user-visible BusinessOS or MIOSA text", () => {
  const unexpected = scan(sourceFiles).filter(
    (hit) => !ALLOWED.some((allow) => allow.file === hit.file && hit.text.includes(allow.text)),
  );
  assert.deepEqual(
    unexpected.map((hit) => `${hit.file}:${hit.line}: ${hit.text}`),
    [],
    "brand strings found; rename them, or add an ALLOWED entry with the reason",
  );
});

test("every allowed internal identifier is still present", () => {
  const hits = scan(sourceFiles);
  for (const allow of ALLOWED) {
    assert.ok(
      hits.some((hit) => hit.file === allow.file && hit.text.includes(allow.text)),
      `stale ALLOWED entry: ${allow.file} ${allow.text}`,
    );
  }
});

test("packaging metadata and release scripts carry no BusinessOS or MIOSA text", () => {
  const hits = scan(METADATA_FILES.map((file) => path.join(desktopDir, file)));
  assert.deepEqual(hits.map((hit) => `${hit.file}:${hit.line}: ${hit.text}`), []);
});

test("the app is named FounderOS, com.founderos.desktop, founderos://", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(desktopDir, "package.json"), "utf8"));
  assert.equal(pkg.productName, "FounderOS");
  const forge = fs.readFileSync(path.join(desktopDir, "forge.config.ts"), "utf8");
  assert.match(forge, /appBundleId: "com\.founderos\.desktop"/);
  assert.match(forge, /schemes: \["founderos"\]/);
  const main = fs.readFileSync(path.join(desktopDir, "src/main/index.ts"), "utf8");
  assert.match(main, /setAsDefaultProtocolClient\("founderos"\)/);
  // The BrowserWindow options moved to window-options.ts (W01-SEC-05b).
  const window = fs.readFileSync(path.join(desktopDir, "src/main/window-options.ts"), "utf8");
  assert.match(window, /title: "FounderOS"/);
});
