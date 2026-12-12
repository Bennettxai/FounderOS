// Shared by the importer's tests: run the preview over a fixture home with
// the recording guard, real git, the minimal exec and a fake bypass list.

import { recordingGuard } from "../../../../tests/fixtures/import-homes/guard";
import { execMinimal } from "../../../../tests/fixtures/import-homes/exec";
import { buildFixtureHome, type FixtureHome } from "../../../../tests/fixtures/import-homes/build";
import { runGit } from "../git";
import { fakeIsBypassFlag } from "../harness/testing";
import { buildPreview, type ImporterDeps, type ImportPreview } from "./preview";

export const MACHINE = "0193a1b2-c3d4-7e5f-8a6b-0000000000aa";

export async function previewFixture(
  opts: { cli?: "ok" | "fail" | "none"; home?: FixtureHome; deps?: Partial<ImporterDeps> } = {},
): Promise<{ fx: FixtureHome; p: ImportPreview; guard: ReturnType<typeof recordingGuard> }> {
  const fx = opts.home ?? buildFixtureHome({ cli: opts.cli });
  const guard = recordingGuard(fx.home);
  const p = await buildPreview({
    guard,
    git: runGit,
    home: fx.home,
    machineId: MACHINE,
    isBypassFlag: fakeIsBypassFlag,
    exec: execMinimal(fx.home),
    ...opts.deps,
  });
  return { fx, p, guard };
}

export function found(p: ImportPreview, source: string) {
  const s = p.preview.sources.find((x) => x.source === source);
  return s ? { ...s.found, skipped: s.skipped.map((k) => k.reason).sort() } : null;
}
