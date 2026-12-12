// The importer's SQL: fixed statements only, explicit columns, never `*`,
// never env_json (S I4, T-43). The guard runs exactly these strings, on a
// read-only connection that never checkpoints. Columns are Paradev's at
// 0d1dedac (packages/host-service/src/db/schema.ts, packages/local-db).
// local.db's project_id columns are read beyond T §3.12's list because v1
// links workspaces to projects only through them; they are ids, nothing more.

export const SQL = {
  hostProjects: "SELECT id, name, repo_path, repo_url, color, worktree_base_dir, deleted_at FROM projects",
  hostWorkspaces: "SELECT id, project_id, worktree_path, branch, name, type, archived_at FROM workspaces",
  hostAgentConfigs:
    "SELECT preset_id, label, command, args_json, prompt_transport, prompt_args_json, resume_args_json, fork_args_json FROM host_agent_configs",
  localProjects: "SELECT id, main_repo_path, name, color, default_branch FROM projects",
  localWorktrees: "SELECT id, project_id, path, branch FROM worktrees",
  localWorkspaces: "SELECT id, project_id, type, branch, name, worktree_id FROM workspaces",
} as const;

export type SqlName = keyof typeof SQL;
export const FIXED_STATEMENTS: readonly string[] = Object.values(SQL);
