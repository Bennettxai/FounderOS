#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

// Uploads latest-mac.yml to a GitHub release with the gh CLI. There is no
// default release repository: FOUNDEROS_RELEASE_OWNER and
// FOUNDEROS_RELEASE_REPO must both be set (the same pair turns on the GitHub
// publisher in forge.config.ts). Nothing is uploaded otherwise.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const owner = process.env.FOUNDEROS_RELEASE_OWNER?.trim();
const repo = process.env.FOUNDEROS_RELEASE_REPO?.trim();
if (!owner || !repo) {
  console.error(
    "No release repository: set FOUNDEROS_RELEASE_OWNER and FOUNDEROS_RELEASE_REPO to upload updater metadata.",
  );
  process.exit(1);
}
const releaseVersion =
  process.env.FOUNDEROS_RELEASE_VERSION ||
  JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).version;
const tag = process.env.FOUNDEROS_RELEASE_TAG || `v${releaseVersion}`;
const makeDir =
  process.env.FOUNDEROS_MAKE_DIR || path.join(root, "out", "make");
const metadataPath =
  process.env.FOUNDEROS_UPDATE_METADATA ||
  path.join(makeDir, "latest-mac.yml");

if (!existsSync(metadataPath)) {
  console.error(`Missing updater metadata at ${metadataPath}`);
  console.error("Run npm run release:metadata first.");
  process.exit(1);
}

const result = spawnSync(
  "gh",
  [
    "release",
    "upload",
    tag,
    metadataPath,
    "--repo",
    `${owner}/${repo}`,
    "--clobber",
  ],
  { stdio: "inherit" },
);

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
