// Resume and fork (T-32, T §3.9). Where a preset has session-id args, a
// launch passes a fresh UUID and the session row keeps it; Resume uses the
// resume args and Fork the fork args, with `{sessionId}` filled. Without an
// id, Resume runs the preset's "latest in this folder" args and says so in
// its label; Fork needs an id. T never reads a harness transcript or
// session file to find an id.

import { fill, SESSION_ID, type Preset } from "../presets";

export type ResumePlan =
  | { ok: true; args: string[]; label: string; mode: "id" | "latest"; harnessSessionId: string | null }
  | { ok: false; reason: string };

export function resumePlan(preset: Preset, harnessSessionId: string | null | undefined): ResumePlan {
  const id = harnessSessionId ?? null;
  if (id && preset.resume_args?.includes(SESSION_ID)) {
    const args = fill(preset.resume_args, id);
    if (args) return { ok: true, args: [...preset.args, ...args], label: `Resume ${preset.label}`, mode: "id", harnessSessionId: id };
  }
  if (preset.resume_latest_args) {
    return {
      ok: true,
      args: [...preset.args, ...preset.resume_latest_args],
      label: `Resume ${preset.label} (latest in this folder)`,
      mode: "latest",
      harnessSessionId: null,
    };
  }
  return { ok: false, reason: `${preset.label} has no way to resume without a session id.` };
}

export function forkPlan(preset: Preset, harnessSessionId: string | null | undefined): ResumePlan {
  const id = harnessSessionId ?? null;
  if (!id) return { ok: false, reason: "Fork needs the session's id, and this session has none." };
  const args = fill(preset.fork_args, id);
  if (!args) return { ok: false, reason: `${preset.label} has no fork.` };
  return { ok: true, args: [...preset.args, ...args], label: `Fork ${preset.label}`, mode: "id", harnessSessionId: null };
}
