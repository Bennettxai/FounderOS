// Capture-only helper for the GladOS archive copy (W16 §3.7), never run anywhere
// else. capture-gladOS.mjs copies it into the copy's scripts/ and runs it with the
// copy's tsx against the empty instance's scratch GLADOS_DB. It writes a year of
// synthetic usage_daily rows from the app's own sample generator
// (sampleUsageHeatmap), so Home shows its usage heatmap without reading any
// transcripts. Roughly one day in three goes to the Codex plan.
import { getDb } from '@/lib/data';
import { sampleUsageHeatmap } from '@/lib/usage-heatmap';

const machine = process.env.GLADOS_USAGE_MACHINE || 'sample-mac';
const today = new Date().toISOString().slice(0, 10);
const heat = sampleUsageHeatmap(today);
const rows = heat.days.map((d, i) => ({ plan: (i % 3 === 0 ? 'codex' : 'claude') as 'codex' | 'claude', day: d.day, burn: d.burn }));
getDb().usageDaily.upsertMax(machine, rows);
console.log(`${rows.length} usage_daily rows for ${machine}, ${heat.since} to ${today}`);
