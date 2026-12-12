//go:build !fos_hosted

package desktophost

// Registry is every app the desktop knows (the ids in
// frontend/src/lib/components/window/moduleWindowRegistry.ts plus its shell
// apps, frontend/src/lib/fos/desktopApps.ts) with the upstream route prefixes
// it calls under /api/v1. The prefixes come from W13-41's boot audit: the
// built /window loaded each app as <url>?embed=true behind a logging stub
// and recorded every API call (BUILD-LOG W13-41). An app is shown only when
// every route registered under each of its prefixes is mounted through the
// firewall (D24, CR5), so remounting a group with its tenancy case brings its
// app back with no change here.
//
// Shell apps: the Terminal (Electron's PTY in the desktop window, a link to
// Compute in a browser tab) and canvas notes call no upstream route. Files,
// Finder and Trash use upstream's filesystem routes, and the OSA apps window
// its deployment routes, which stay removed (W01-SEC-01b).
var Registry = []App{
	{ID: "terminal"},
	{ID: "notes"},
	{ID: "files", Prefixes: []string{"filesystem"}},
	{ID: "finder", Prefixes: []string{"filesystem"}},
	{ID: "trash", Prefixes: []string{"filesystem"}},
	{ID: "osa-apps", Prefixes: []string{"osa/deployment"}},
	{ID: "agents", Prefixes: []string{"workspace-agents", "workspaces"}},
	{ID: "analytics", Prefixes: []string{"manage-analytics", "workspaces"}},
	{ID: "apps", Prefixes: []string{"workspaces"}},
	{ID: "assets", Prefixes: []string{"assets", "workspaces"}},
	{ID: "boards", Prefixes: []string{"boards", "workspaces"}},
	{ID: "builders", Prefixes: []string{"builders", "workspaces"}},
	{ID: "calendar", Prefixes: []string{"calendar", "integrations", "workspace", "workspaces"}},
	{ID: "campaigns", Prefixes: []string{"campaigns", "workspaces"}},
	{ID: "chat", Prefixes: []string{"chat", "osa", "workspaces"}},
	{ID: "clients", Prefixes: []string{"clients", "workspaces"}},
	{ID: "communication", Prefixes: []string{"comms", "integrations", "modules", "notifications", "organizations", "projects", "workspaces"}},
	{ID: "connectors", Prefixes: []string{"integrations", "workspaces"}},
	{ID: "content", Prefixes: []string{"workspaces"}},
	{ID: "contexts", Prefixes: []string{"knowledge", "workspaces"}},
	{ID: "conversations", Prefixes: []string{"chat", "osa", "workspaces"}},
	{ID: "crm", Prefixes: []string{"clients", "crm", "workspaces"}},
	{ID: "dashboard", Prefixes: []string{"dashboard", "workspaces"}},
	{ID: "data", Prefixes: []string{"manage-data", "workspaces"}},
	{ID: "deliverables", Prefixes: []string{"deliverables", "workspaces"}},
	{ID: "drive", Prefixes: []string{"drive", "workspaces"}},
	{ID: "engines", Prefixes: []string{"engines", "workspaces"}},
	{ID: "finance", Prefixes: []string{"crm", "workspaces"}},
	{ID: "glossary", Prefixes: []string{"glossary", "workspaces"}},
	{ID: "help", Prefixes: []string{"workspaces"}},
	{ID: "inbox", Prefixes: []string{"notifications", "workspaces"}},
	{ID: "intelligence", Prefixes: []string{"intelligence", "workspaces"}},
	{ID: "knowledge", Prefixes: []string{"knowledge", "workspaces"}},
	{ID: "modules", Prefixes: []string{"workspaces"}},
	{ID: "notifications", Prefixes: []string{"notifications", "workspaces"}},
	{ID: "offers", Prefixes: []string{"offers", "workspaces"}},
	{ID: "pages", Prefixes: []string{"knowledge", "workspaces"}},
	{ID: "personas", Prefixes: []string{"personas", "workspaces"}},
	{ID: "pipelines", Prefixes: []string{"crm", "workspaces"}},
	{ID: "platform", Prefixes: []string{"dashboard", "workspaces"}},
	{ID: "projects", Prefixes: []string{"projects", "workspaces"}},
	{ID: "relationships", Prefixes: []string{"clients", "workspaces"}},
	{ID: "resources", Prefixes: []string{"resources", "workspaces"}},
	{ID: "rhythm", Prefixes: []string{"rhythm", "workspaces"}},
	{ID: "settings", Prefixes: []string{"workspaces"}},
	{ID: "sites", Prefixes: []string{"sites", "workspaces"}},
	{ID: "tasks", Prefixes: []string{"dashboard", "projects", "team", "workspaces"}},
	{ID: "team", Prefixes: []string{"team", "workspaces"}},
	// The audit saw no call from these within 5 s (each may have stopped
	// early on the stub), so they stay hidden until one is audited.
	{ID: "admin", Unaudited: true},
	{ID: "ai-settings", Unaudited: true},
	{ID: "code", Unaudited: true},
	{ID: "computer", Unaudited: true},
	{ID: "daily", Unaudited: true},
	{ID: "engine", Unaudited: true},
	{ID: "integrations", Unaudited: true},
	{ID: "nodes", Unaudited: true},
	{ID: "profile", Unaudited: true},
	{ID: "tables", Unaudited: true},
	{ID: "usage", Unaudited: true},
	{ID: "voice-notes", Unaudited: true},
}
