/**
 * Writes the Go fake's fixture worlds (M03 §6.12, B01) from the fork's own
 * view builders: desktop/backend-go/internal/founderos/cintel/testdata/worlds/<scenario>.json.
 * So the fake serves exactly what the fork would. `--check` exits 1 when stale.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { allViews, SCENARIOS } from "../src/modules/lab/fakes/all-views";

export const FIXTURE_DIR = path.resolve(__dirname, "../../../desktop/backend-go/internal/founderos/cintel/testdata/worlds");

export function fixtureText(s: (typeof SCENARIOS)[number]): string {
  return `${JSON.stringify(allViews(s), null, 1)}\n`;
}

if (require.main === module) {
  const check = process.argv.includes("--check");
  let stale = 0;
  mkdirSync(FIXTURE_DIR, { recursive: true });
  for (const s of SCENARIOS) {
    const file = path.join(FIXTURE_DIR, `${s}.json`);
    const text = fixtureText(s);
    if (check) {
      let cur = "";
      try {
        cur = readFileSync(file, "utf8");
      } catch {
        cur = "";
      }
      if (cur !== text) {
        console.error(`stale: ${file}`);
        stale++;
      }
    } else writeFileSync(file, text);
  }
  if (check && stale) process.exit(1);
  console.log(check ? "fixtures up to date" : `wrote ${SCENARIOS.length} worlds to ${FIXTURE_DIR}`);
}
