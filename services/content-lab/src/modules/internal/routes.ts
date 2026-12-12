/**
 * The internal/v1 route table (M03 §5.2). openapi.internal.yaml is generated
 * from it (scripts/gen-contract.ts) and internal-contract.test.ts checks it
 * equals the controllers' Nest metadata, so the contract and the code can't drift.
 */
export type RouteDef = { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; path: string; summary: string; acting: boolean; body?: string; response?: string; status?: number; query?: string[] };

export const INTERNAL_ROUTES: RouteDef[] = [
  { method: "POST", path: "/internal/v1/workspaces", summary: "Create or find the CINTEL workspace for a FounderOS workspace", acting: false, body: "WorkspaceIn", response: "WorkspaceOut", status: 201 },
  { method: "DELETE", path: "/internal/v1/workspaces/{id}", summary: "Delete a workspace and everything in it", acting: false, status: 204 },
  { method: "GET", path: "/internal/v1/sources", summary: "Sources (creators with a Lab kind)", acting: true, response: "SourceList", query: ["kind", "platform", "limit", "cursor"] },
  { method: "POST", path: "/internal/v1/sources", summary: "Add a source", acting: true, body: "SourceIn", response: "Source", status: 201 },
  { method: "POST", path: "/internal/v1/sources/bulk", summary: "Add sources from pasted lines", acting: true, body: "BulkIn", response: "BulkOut" },
  { method: "PATCH", path: "/internal/v1/sources/{id}", summary: "Change a source", acting: true, body: "SourcePatch", response: "Source" },
  { method: "DELETE", path: "/internal/v1/sources/{id}", summary: "Stop tracking a source", acting: true, response: "SourceDeleted", query: ["keep_posts"] },
  { method: "POST", path: "/internal/v1/runs/plan", summary: "Plan a run: estimate, no side effects", acting: true, body: "PlanIn", response: "PlanEstimate" },
  { method: "POST", path: "/internal/v1/runs", summary: "Start a run (costed kinds need a reservation)", acting: true, body: "RunIn", response: "RunStarted", status: 202 },
  { method: "GET", path: "/internal/v1/runs", summary: "Runs", acting: true, response: "RunList", query: ["state", "limit"] },
  { method: "GET", path: "/internal/v1/runs/{id}", summary: "Run progress", acting: true, response: "RunProgress" },
  { method: "POST", path: "/internal/v1/runs/{id}/stop", summary: "Stop a run", acting: true, response: "RunStopped" },
  { method: "GET", path: "/internal/v1/schedule", summary: "Jobs: free ones in the fork, money ones in Go", acting: true, response: "ScheduleList" },
  { method: "PUT", path: "/internal/v1/schedule/{job}", summary: "Switch a free job", acting: true, body: "ScheduleIn", response: "ScheduleRow" },
  { method: "GET", path: "/internal/v1/schedule/due", summary: "Money jobs due now (plan only)", acting: true, response: "DueList", query: ["now"] },
  { method: "GET", path: "/internal/v1/pages/{page}", summary: "A page view model", acting: true, response: "PageView", query: ["period", "platform", "class", "state", "event", "days", "dual_high", "mine", "format", "quadrant", "creator", "cursor", "limit", "idea", "group", "apify_key", "studio_off"] },
  { method: "GET", path: "/internal/v1/sheets/{kind}/{id}", summary: "A sheet view model", acting: true, response: "SheetView", query: ["ver", "apify_key", "studio_off"] },
  { method: "GET", path: "/internal/v1/ask", summary: "Ask the Lab (deterministic, cited)", acting: true, response: "AskView", query: ["q", "apify_key"] },
  { method: "GET", path: "/internal/v1/setup", summary: "The Setup view", acting: true, response: "SetupView", query: ["apify_key"] },
  { method: "GET", path: "/internal/v1/audience", summary: "Owned accounts' followers, a 30-day series and the change (W10-29)", acting: true, response: "AudienceView" },
  { method: "POST", path: "/internal/v1/posts/{id}/exogenous", summary: "Mark an outside push (owned posts)", acting: true, body: "ExoIn", response: "ExoOut" },
  { method: "DELETE", path: "/internal/v1/posts/{id}/exogenous", summary: "Clear an outside push", acting: true, response: "ExoOut" },
  { method: "POST", path: "/internal/v1/ideas/prepare", summary: "Grounded prompts for Generate or from_event (no model call)", acting: true, body: "IdeasPrepareIn", response: "IdeasPrepared" },
  { method: "POST", path: "/internal/v1/ideas/commit", summary: "Validate, ground, dedupe, rank and store model results", acting: true, body: "IdeasCommitIn", response: "IdeasCommitted" },
  { method: "POST", path: "/internal/v1/ideas", summary: "New idea (grounding rule answers inline)", acting: true, body: "IdeaCreateIn", response: "IdeaCreated", status: 201 },
  { method: "POST", path: "/internal/v1/ideas/{id}/state", summary: "Open, use or dismiss an idea", acting: true, body: "IdeaStateIn", response: "IdeaStateOut" },
  { method: "GET", path: "/internal/v1/ideas/{id}/handoff", summary: "The StudioHandoff for Send to Studio", acting: true, response: "StudioHandoff", query: ["lab_url"] },
  { method: "POST", path: "/internal/v1/scripts/prepare", summary: "The script prompt", acting: true, body: "ScriptPrepareIn", response: "ScriptPrepared" },
  { method: "POST", path: "/internal/v1/scripts/commit", summary: "Store a script version with its rule pack", acting: true, body: "ScriptCommitIn", response: "ScriptCommitted" },
  { method: "PATCH", path: "/internal/v1/scripts/{id}", summary: "Save a hand edit (stale base is 409)", acting: true, body: "ScriptPatchIn", response: "VersionOut" },
  { method: "POST", path: "/internal/v1/scripts/{id}/restore", summary: "Restore a version as a new one", acting: true, body: "RestoreIn", response: "VersionOut" },
  { method: "POST", path: "/internal/v1/scripts/{id}/judge/prepare", summary: "Pairwise hook judge prompts, 2 per pair", acting: true, body: "JudgePrepareIn", response: "JudgePrepared" },
  { method: "POST", path: "/internal/v1/scripts/{id}/judge/commit", summary: "Store the judge's lean", acting: true, body: "JudgeCommitIn", response: "JudgeCommitted" },
  { method: "POST", path: "/internal/v1/predictions", summary: "Freeze a prediction (immutable)", acting: true, body: "PredictionIn", response: "PredictionOut", status: 201 },
  { method: "POST", path: "/internal/v1/predictions/{id}/void", summary: "Void a prediction with a reason", acting: true, body: "VoidIn", response: "VoidOut" },
  { method: "POST", path: "/internal/v1/tests", summary: "Log a test", acting: true, body: "TestIn", response: "TestOut", status: 201 },
  { method: "PATCH", path: "/internal/v1/tests/{id}", summary: "Change a test", acting: true, body: "TestPatch", response: "TestStateOut" },
  { method: "POST", path: "/internal/v1/radar/events/{id}", summary: "Dismiss, merge or rename an event", acting: true, body: "EventActionIn", response: "EventActionOut" },
  { method: "GET", path: "/internal/v1/usage", summary: "Usage outbox rows after a cursor", acting: true, response: "UsagePage", query: ["after", "limit"] },
  { method: "POST", path: "/internal/v1/usage/ack", summary: "Ack outbox rows through an id", acting: true, body: "AckIn", status: 204 },
];
