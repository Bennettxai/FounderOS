import { existsSync, mkdirSync, writeFileSync } from "fs";
import path from "path";

// First-run scaffolding for the user's FounderOS home folder (~/FounderOS).
//
// When someone installs the app and opens the built-in terminal, it lands them
// in this folder. Without seeding, it is empty - any coding agent they run
// (Claude Code, Codex, etc.) has no context. This writes the agent-onboarding
// docs so ANY harness immediately understands FounderOS: how to operate it,
// its live engine + API, and where the user's data is.
//
// Idempotent: the guide files are only written if missing (never clobber a
// user's edits); status.json is always refreshed with the live engine/API
// values so an agent can read the current running state.

export interface ScaffoldContext {
  engineUrl: string; // e.g. http://127.0.0.1:4200 (empty if the engine isn't up)
  apiUrl: string; // FounderOS API, e.g. http://127.0.0.1:8801
  version: string; // app version
  dataDir: string; // where the engine stores its SQLite + workspaces
}

const AGENT_GUIDE = (
  ctx: ScaffoldContext,
) => `# FounderOS - Agent Operating Guide

You are an AI agent working inside a user's **FounderOS** install. This file
tells you what FounderOS is and how to operate it. Read it fully before acting.

## What FounderOS is
A local-first operating system for running a company: a built-in
**OptimalEngine** (the user's knowledge base / memory), the FounderOS API, and
modules such as Studio, Content Lab, Agents, Brain and Compute. The user owns
their data - it lives on this machine.

## Where things are
- **This folder** (\`~/FounderOS\`) is the user's workspace - notes, exports, and
  anything you create for them go here.
- **The engine's data** (the knowledge base) lives at:
  \`${ctx.dataDir}\`
  (\`index.db\` = SQLite knowledge store, \`workspaces/\` = governed markdown, \`cache/\`).
  These are the user's files - they can be read, edited, and backed up.
- **The app itself** is a compiled desktop app; its source is NOT here (that is a
  developer repo). Do not look for app source in this folder.

## The live engine (read current values from \`.founderos/status.json\`)
- Engine API base: \`${ctx.engineUrl || "(starting - see .founderos/status.json)"}\`
- Health: \`GET {engine}/api/health\`
- Memory / knowledge: \`GET|POST {engine}/api/memory\`
- Always read \`.founderos/status.json\` for the CURRENT engine URL/port - it can
  change between runs. Check the engine is up before calling it:
  \`curl -s {engine}/api/health\`

## The FounderOS API
- Base URL: \`${ctx.apiUrl}\` (set by FOUNDEROS_API_URL)
- Health: \`GET {api}/health\`. Most routes need the user's session.

## How to operate it (common tasks)
- **Understand the user**: read the engine's knowledge - \`curl {engine}/api/health\`
  then query \`/api/memory\`; browse \`${ctx.dataDir}/workspaces/\`.
- **Add knowledge**: write markdown into the workspace, or POST to \`/api/memory\`.
- **Check status**: read \`.founderos/status.json\` (engine up? API url? version?).
- **Make changes for the user**: work in this folder; keep their data intact;
  never delete without asking.

## Rules
- The user's data is theirs. Read freely; change carefully; never destroy without
  explicit instruction.
- Prefer the engine's API + the files in the data dir over guessing.
- If the engine is down, say so (the app may still be starting).
- Actions that spend money, send messages or change outside systems go through
  FounderOS approvals. Do not use permission-bypass flags.

Version: ${ctx.version}
`;

const README = (ctx: ScaffoldContext) => `# Your FounderOS

This is your FounderOS workspace folder. Your built-in engine (your knowledge
base) is running locally and stores its data at:

    ${ctx.dataDir}

Open the built-in terminal (it starts here) and run any AI coding agent - it will
read \`CLAUDE.md\` / \`AGENTS.md\` in this folder and immediately understand your
FounderOS: how to use it, your data, and its API.

- App version: ${ctx.version}
- API: ${ctx.apiUrl}
- Live engine + status: see \`.founderos/status.json\`
`;

// Write the onboarding docs (only if missing) + always refresh live status.
export function scaffoldFounderOSHome(
  dir: string,
  ctx: ScaffoldContext,
): void {
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const meta = path.join(dir, ".founderos");
    if (!existsSync(meta)) mkdirSync(meta, { recursive: true });

    // Agent guides - written once, never clobbered (respect user edits).
    const claude = path.join(dir, "CLAUDE.md");
    if (!existsSync(claude)) writeFileSync(claude, AGENT_GUIDE(ctx), "utf8");
    // AGENTS.md for harnesses that read that name (Codex, etc.) - same content.
    const agents = path.join(dir, "AGENTS.md");
    if (!existsSync(agents)) writeFileSync(agents, AGENT_GUIDE(ctx), "utf8");
    const readme = path.join(dir, "README.md");
    if (!existsSync(readme)) writeFileSync(readme, README(ctx), "utf8");

    // Live status - ALWAYS refreshed so an agent reads the current engine/cloud.
    writeFileSync(
      path.join(meta, "status.json"),
      JSON.stringify(
        {
          engineUrl: ctx.engineUrl,
          apiUrl: ctx.apiUrl,
          version: ctx.version,
          dataDir: ctx.dataDir,
          updatedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
  } catch (e) {
    console.warn("[scaffold] could not scaffold FounderOS home:", e);
  }
}
