// What a packaged FounderOS carries besides its code (forge.config.ts), and
// the checks around it (X32).
//
// - The web app: web/dist, built by `npm run build:frontend`.
// - The local Go server: resources/bin/<platform>-<arch>/founderos-server,
//   built by `npm run build:backend`.
// - OptimalEngine: resources/engine/<platform>-<arch>/, the prod release
//   staged by `npm run build:engine`.
// - The PTY daemon: resources/pty-daemon/<platform>-<arch>/ (its bundle, the
//   pinned Node 22 runtime and node-pty), staged by `npm run stage:pty-daemon`.
//
// `npm run make` builds all three first (premake). A package started without
// them fails before packaging, naming the command to run, rather than
// shipping an app that is missing a piece.

import fs from "node:fs";
import path from "node:path";

export interface RequiredResource {
  label: string;
  path: string;
  build: string;
}

export function requiredResources(
  desktopDir: string,
  webDist: string,
  platform: string,
  arch: string,
): RequiredResource[] {
  const target = `${platform}-${arch}`;
  const server = platform === "win32" ? "founderos-server.exe" : "founderos-server";
  const engine = platform === "win32" ? "optimal.bat" : "optimal";
  return [
    { label: "web app", path: path.join(webDist, "index.html"), build: "npm run build:frontend" },
    {
      label: "local server",
      path: path.join(desktopDir, "resources", "bin", target, server),
      build: `npm run build:backend -- ${target}`,
    },
    {
      label: "OptimalEngine release",
      path: path.join(desktopDir, "resources", "engine", target, "bin", engine),
      build: "npm run build:engine",
    },
    {
      // T (2.2, CR51): the terminal service and its pinned Node runtime.
      label: "PTY daemon",
      path: path.join(desktopDir, "resources", "pty-daemon", target, "node"),
      build: "npm run stage:pty-daemon",
    },
  ];
}

export function missingResources(resources: RequiredResource[]): string[] {
  return resources
    .filter((resource) => !fs.existsSync(resource.path))
    .map((resource) => `${resource.label}: ${resource.path} is missing (run ${resource.build})`);
}

// extraResource copies resources/bin and resources/engine whole. Keep only
// the packaged target's folder in each, so an arm64 app does not carry other
// platforms' builds. Returns the removed paths.
export function pruneOtherTargets(
  packagedResourcesDir: string,
  platform: string,
  arch: string,
): string[] {
  const keep = `${platform}-${arch}`;
  const removed: string[] = [];
  for (const dir of ["bin", "engine", "canopy", "pty-daemon"]) {
    const root = path.join(packagedResourcesDir, dir);
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root)) {
      if (entry === keep) continue;
      const full = path.join(root, entry);
      fs.rmSync(full, { recursive: true, force: true });
      removed.push(full);
    }
  }
  return removed;
}
