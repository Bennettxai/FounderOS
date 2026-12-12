/**
 * FounderOS branches inside CINTEL workers without a module cycle: LabWorkers
 * registers them at boot; AnalysisWorker and DailyReportWorker call them.
 */
export const labHooks: {
  analyze?: (ws: string, runId: string | null, postIds: string[]) => Promise<{ analyzed: number; skipped: number; notConfigured: boolean }>;
  brief?: () => Promise<void>;
} = {};

export const fosMode = (): boolean => (process.env["FOS_MODE"] ?? "1") === "1";
