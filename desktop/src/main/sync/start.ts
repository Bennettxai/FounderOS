import { initDatabase } from "../database/sqlite";
import { SyncEngine } from "./engine";
import { resolveApiUrl } from "../api-url";

// The local SQLite database and its sync engine, which main starts at boot.
// Moved out of upstream's ipc/database.ts when W01-SEC-15c deleted that
// module's dead `db:*` IPC handlers (raw SQL, no sender check, never
// registered since W01-SEC-05a).

// Sync target: the FounderOS API (FOUNDEROS_API_URL, default the dev-local
// backend). No cloud default.
const SYNC_SERVER_URL = resolveApiUrl();

let syncEngine: SyncEngine | null = null;

/** Open the local database and configure the sync engine. */
export function initializeDatabaseSystem(): void {
  console.log("Initializing database system...");
  initDatabase();
  syncEngine = new SyncEngine({
    serverUrl: SYNC_SERVER_URL,
    syncInterval: 5 * 60 * 1000, // 5 minutes
    debounceTime: 500,
    maxRetries: 3,
  });
  console.log(`Sync engine configured with server: ${SYNC_SERVER_URL}`);
}

/** Start the sync engine. */
export function startSync(): void {
  if (syncEngine) {
    syncEngine.start();
    console.log("Sync engine started");
  }
}

/** Stop the sync engine. */
export function stopSync(): void {
  if (syncEngine) {
    syncEngine.stop();
    console.log("Sync engine stopped");
  }
}
