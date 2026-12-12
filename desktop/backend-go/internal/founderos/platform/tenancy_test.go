package platform_test

// The tenancy suite (SPEC §6.2, X08). Routes are discovered from the gin
// route table, so a new FounderOS route without a tenancy fixture fails here.
// For two workspaces A and B it asserts, for every route:
//   - no session (or no machine token) is a 401, and a viewer-role member
//     (below the minimum role of every route) gets 403;
//   - a member of A gets 404 for workspace B, and 404 on every B id;
//   - every route is registered through platform.Routes (so it carries its gate);
// and, for every fos_* table, that a raw query as fos_app without
// app.workspace_id returns zero rows, and with A's setting returns no B rows.
//
// Adding a module: give each new route with path params an entry in
// paramFixtures (ids come from world.ids, filled by fixtureQueries), each new
// table a row in tableSeeds, and list params that aren't workspace ids (a
// module name, a step id) in globalParams. Public routes (no workspace
// header) must be on platform.PublicRoutes; the suite probes them with a
// bogus credential and expects 404, and 401 without a session where one is
// needed.

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/middleware"
)

type world struct {
	ws               uuid.UUID
	owner, member    fostest.User
	viewer, stranger fostest.User
	machineToken     string
	ids              map[string]string // fixture ids by name
}

type suiteEnv struct {
	pool   *pgxpool.Pool
	d      *platform.Deps
	engine *gin.Engine
	a, b   world
}

// paramFixtures maps every route with path params to the ids it needs, taken
// from one world. A route with params and no entry fails the suite.
var paramFixtures = map[string]func(w world) map[string]string{
	// M03 Content Lab. Fork ids (posts, ideas, scripts, events, predictions,
	// tests, sources) live in the CINTEL fork, scoped by the acting workspace;
	// the fork's own tenancy suite (internal-tenancy.test.ts) covers them, so
	// they're listed in globalParams. Runs are Go rows (fos_lab_runs).
	"/api/v1/fos/lab/pages/:page": func(w world) map[string]string { return map[string]string{"page": "today"} },
	// W14: a notification is its person's own (upstream's owner-scoped read).
	"/api/v1/fos/notifications/:id/target": func(w world) map[string]string { return map[string]string{"id": w.ids["w14_notification"]} },
	"/api/v1/fos/lab/sheets/:kind/:id": func(w world) map[string]string {
		return map[string]string{"kind": "post", "id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-post-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/sources/:id": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-src-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/posts/:id/exogenous": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-post-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/ideas/:id/state": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-idea-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/ideas/:id/send-to-studio": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-idea-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/scripts/:id": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-script-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/scripts/:id/restore": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-script-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/scripts/:id/judge": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-script-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/predictions/:id/void": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-pred-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/tests/:id": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-test-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/radar/events/:id": func(w world) map[string]string {
		return map[string]string{"id": uuid.NewSHA1(uuid.NameSpaceOID, []byte("lab-event-"+w.ws.String())).String()}
	},
	"/api/v1/fos/lab/runs/:id":          func(w world) map[string]string { return map[string]string{"id": w.ids["m03_run"]} },
	"/api/v1/fos/lab/runs/:id/stop":     func(w world) map[string]string { return map[string]string{"id": w.ids["m03_run"]} },
	"/api/v1/fos/lab/runs/:id/stream":   func(w world) map[string]string { return map[string]string{"id": w.ids["m03_run"]} },
	"/api/v1/fos/lab/spend/lines/:line": func(w world) map[string]string { return map[string]string{"line": "apify.sync"} },
	"/api/v1/fos/lab/schedule/:job":     func(w world) map[string]string { return map[string]string{"job": "lab-radar"} },
	"/api/v1/fos/approvals/:id":         func(w world) map[string]string { return map[string]string{"id": w.ids["approval"]} },
	"/api/v1/fos/approvals/:id/approve": func(w world) map[string]string { return map[string]string{"id": w.ids["approval"]} },
	"/api/v1/fos/approvals/:id/reject":  func(w world) map[string]string { return map[string]string{"id": w.ids["approval"]} },
	"/api/v1/fos/approvals/:id/cancel":  func(w world) map[string]string { return map[string]string{"id": w.ids["approval"]} },
	// M12 Settings.
	"/api/v1/fos/settings/members/:userId":          func(w world) map[string]string { return map[string]string{"userId": w.ids["member_user"]} },
	"/api/v1/fos/settings/members/:userId/activity": func(w world) map[string]string { return map[string]string{"userId": w.ids["member_user"]} },
	"/api/v1/fos/settings/invites/:id":              func(w world) map[string]string { return map[string]string{"id": w.ids["invite"]} },
	"/api/v1/fos/settings/security/sessions/:id":    func(w world) map[string]string { return map[string]string{"id": w.ids["owner_session"]} },
	"/api/v1/fos/settings/departments/:id":          func(w world) map[string]string { return map[string]string{"id": w.ids["department"]} },
	"/api/v1/fos/settings/modules/:module":          func(w world) map[string]string { return map[string]string{"module": "studio"} },
	"/api/v1/fos/settings/setup/steps/:id/mark":     func(w world) map[string]string { return map[string]string{"id": "manual.backup"} },
	// M05 Agents and Chat.
	"/api/v1/fos/agents/:id":           func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/agents/:id/tools":     func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/agents/:id/avatar":    func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/agents/:id/creature":  func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/threads/:id":          func(w world) map[string]string { return map[string]string{"id": w.ids["m05_thread"]} },
	"/api/v1/fos/threads/:id/messages": func(w world) map[string]string { return map[string]string{"id": w.ids["m05_thread"]} },
	"/api/v1/fos/threads/:id/messages/:mid": func(w world) map[string]string {
		return map[string]string{"id": w.ids["m05_thread"], "mid": w.ids["m05_message"]}
	},
	"/api/v1/fos/threads/:id/messages/:mid/retry": func(w world) map[string]string {
		return map[string]string{"id": w.ids["m05_thread"], "mid": w.ids["m05_message"]}
	},
	"/api/v1/fos/threads/:id/stream": func(w world) map[string]string { return map[string]string{"id": w.ids["m05_thread"]} },
	"/api/v1/fos/threads/:id/runs/:run_id/cancel": func(w world) map[string]string {
		return map[string]string{"id": w.ids["m05_thread"], "run_id": w.ids["m05_run"]}
	},
	"/api/v1/fos/threads/:id/commit": func(w world) map[string]string { return map[string]string{"id": w.ids["m05_thread"]} },
	// 2.2 A: the Conductor's routes.
	"/api/v1/fos/conductor/queue/:message_id": func(w world) map[string]string { return map[string]string{"message_id": w.ids["m05_message"]} },
	"/api/v1/fos/conductor/plans/:id":         func(w world) map[string]string { return map[string]string{"id": w.ids["a22_plan"]} },
	"/api/v1/fos/conductor/plans/:id/run":     func(w world) map[string]string { return map[string]string{"id": w.ids["a22_plan"]} },
	"/api/v1/fos/conductor/plans/:id/cancel":  func(w world) map[string]string { return map[string]string{"id": w.ids["a22_plan"]} },
	"/api/v1/fos/conductor/access/:window_id": func(w world) map[string]string { return map[string]string{"window_id": w.ids["a22_window"]} },
	// M05 P5.
	"/api/v1/fos/agents/:id/runs":       func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/agents/:id/run":        func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/agents/:id/works-with": func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/agents/:id/connected":  func(w world) map[string]string { return map[string]string{"id": w.ids["m05_agent"]} },
	"/api/v1/fos/agents/runs/:run_id":   func(w world) map[string]string { return map[string]string{"run_id": w.ids["m05_run"]} },
	"/api/v1/fos/agents/people/:id":     func(w world) map[string]string { return map[string]string{"id": w.ids["m05_person"]} },
	"/api/v1/fos/agents/tasks/:id":      func(w world) map[string]string { return map[string]string{"id": w.ids["m05_task"]} },
	"/api/v1/fos/agents/tasks/:id/run":  func(w world) map[string]string { return map[string]string{"id": w.ids["m05_task"]} },
	"/api/v1/fos/agents/schedules/:id":  func(w world) map[string]string { return map[string]string{"id": w.ids["m05_schedule"]} },
	// M07 Brain: OE node slugs are names inside the workspace's own engine.
	"/api/v1/fos/brain/nodes/:slug/files": func(w world) map[string]string { return map[string]string{"slug": "inbox"} },
	"/api/v1/fos/brain/asks/:id":          func(w world) map[string]string { return map[string]string{"id": w.ids["m07_ask"]} },
	"/api/v1/fos/brain/asks/:id/stream":   func(w world) map[string]string { return map[string]string{"id": w.ids["m07_ask"]} },
	"/api/v1/fos/brain/asks/:id/cancel":   func(w world) map[string]string { return map[string]string{"id": w.ids["m07_ask"]} },
	"/api/v1/fos/brain/ingests/:id/retry": func(w world) map[string]string { return map[string]string{"id": w.ids["m07_ingest"]} },
	// W06 Brain: department ids, so B's never resolve in A.
	"/api/v1/fos/brain/focus/:department_id":   func(w world) map[string]string { return map[string]string{"department_id": w.ids["w06_mapped"]} },
	"/api/v1/fos/brain/mapping/:department_id": func(w world) map[string]string { return map[string]string{"department_id": w.ids["w06_mapped"]} },
	// M08 Skills: slugs carry the workspace id (tableSeeds), so B's never resolve in A.
	"/api/v1/fos/skills/:slug":               func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/files":         func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/files/content": func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/versions":      func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/versions/:sha": func(w world) map[string]string {
		return map[string]string{"slug": w.ids["m08_skill"], "sha": w.ids["m08_sha"]}
	},
	"/api/v1/fos/skills/:slug/runs":   func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/body":   func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/agents": func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/agents/:agent_id": func(w world) map[string]string {
		return map[string]string{"slug": w.ids["m08_skill"], "agent_id": w.ids["m05_agent"]}
	},
	"/api/v1/fos/skills/:slug/deps": func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/:slug/deps/:builds_on": func(w world) map[string]string {
		return map[string]string{"slug": w.ids["m08_skill"], "builds_on": w.ids["m08_base"]}
	},
	"/api/v1/fos/skills/:slug/reindex":     func(w world) map[string]string { return map[string]string{"slug": w.ids["m08_skill"]} },
	"/api/v1/fos/skills/import/:id/commit": func(w world) map[string]string { return map[string]string{"id": w.ids["m08_import"]} },
	// M09 Blueprint: a node id is <kind>:<registry id>; B's department is not in A's compile.
	"/api/v1/fos/blueprint/nodes/*id": func(w world) map[string]string { return map[string]string{"id": "department:" + w.ids["department"]} },
	// M10 Connections: slugs and fields are catalogue names, not workspace rows.
	"/api/v1/fos/connections/:slug":                func(w world) map[string]string { return map[string]string{"slug": "attio"} },
	"/api/v1/fos/connections/:slug/secrets":        func(w world) map[string]string { return map[string]string{"slug": "attio"} },
	"/api/v1/fos/connections/:slug/secrets/:field": func(w world) map[string]string { return map[string]string{"slug": "attio", "field": "ATTIO_API_KEY"} },
	"/api/v1/fos/connections/:slug/config":         func(w world) map[string]string { return map[string]string{"slug": "gohighlevel"} },
	"/api/v1/fos/connections/:slug/test":           func(w world) map[string]string { return map[string]string{"slug": "attio"} },
	"/api/v1/fos/connections/:slug/oauth/start":    func(w world) map[string]string { return map[string]string{"slug": "gmail"} },
	"/api/v1/fos/connections/:slug/oauth":          func(w world) map[string]string { return map[string]string{"slug": "gmail"} },
	// M06 Compute.
	"/api/v1/fos/compute/computers/:id":        func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/viewer": func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/token":  func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/actions/:action": func(w world) map[string]string {
		return map[string]string{"id": w.ids["m06_computer"], "action": "start"}
	},
	"/api/v1/fos/compute/computers/:id/assignment":    func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/history":       func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/exec":          func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/exec/stream":   func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/files":         func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	"/api/v1/fos/compute/computers/:id/files/content": func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	// M11 Usage.
	"/api/v1/fos/usage/budgets/:id": func(w world) map[string]string { return map[string]string{"id": w.ids["m11_budget"]} },
	// W04: a reporter is a machine in the registry (B's computer from A is 404).
	"/api/v1/fos/usage/burn/reporters/:id": func(w world) map[string]string { return map[string]string{"id": w.ids["m06_computer"]} },
	// M04 Funnel.
	"/api/v1/fos/funnel/lead-magnets/:id":             func(w world) map[string]string { return map[string]string{"id": w.ids["m04_magnet"]} },
	"/api/v1/fos/funnel/journeys/:id":                 func(w world) map[string]string { return map[string]string{"id": "attio:rec_" + w.ws.String()[:8]} },
	"/api/v1/fos/funnel/attribution/leads/:id/events": func(w world) map[string]string { return map[string]string{"id": "ld_" + w.ws.String()[:8]} },
	// M02 Studio (generated from the route table: TestZZPrintFixtures).
	"/api/v1/fos-worker/studio/assets/:id/used":        func(w world) map[string]string { return map[string]string{"id": w.ids["m02_asset"]} },
	"/api/v1/fos-worker/studio/edits/:id":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos-worker/studio/footage/:clip_id/index": func(w world) map[string]string { return map[string]string{"clip_id": w.ids["m02_clip"]} },
	"/api/v1/fos-worker/studio/jobs/:id":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_job"]} },
	"/api/v1/fos-worker/studio/jobs/:id/claim":         func(w world) map[string]string { return map[string]string{"id": w.ids["m02_job"]} },
	"/api/v1/fos-worker/studio/jobs/:id/finish":        func(w world) map[string]string { return map[string]string{"id": w.ids["m02_job"]} },
	"/api/v1/fos-worker/studio/jobs/:id/inputs":        func(w world) map[string]string { return map[string]string{"id": w.ids["m02_job"]} },
	"/api/v1/fos-worker/studio/revisions/:id":          func(w world) map[string]string { return map[string]string{"id": w.ids["m02_note"]} },
	"/api/v1/fos-worker/studio/runs/:id":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_run"]} },
	"/api/v1/fos-worker/studio/style-sources/:id":      func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style_source"]} },
	"/api/v1/fos-worker/studio/styles/:id/demo":        func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos-worker/studio/uploads/:id/complete":   func(w world) map[string]string { return map[string]string{"id": w.ids["m02_upload"]} },
	"/api/v1/fos-worker/studio/uploads/:id/parts/:n":   func(w world) map[string]string { return map[string]string{"id": w.ids["m02_upload"], "n": "1"} },
	"/api/v1/fos/studio/actions/:id/undo":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_action"]} },
	"/api/v1/fos/studio/assets/:id":                    func(w world) map[string]string { return map[string]string{"id": w.ids["m02_asset"]} },
	"/api/v1/fos/studio/assets/:id/ban":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_asset"]} },
	"/api/v1/fos/studio/assets/:id/unban":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_asset"]} },
	"/api/v1/fos/studio/clips/:id":                     func(w world) map[string]string { return map[string]string{"id": w.ids["m02_clip"]} },
	"/api/v1/fos/studio/dump/plans/:id":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_dump_plan"]} },
	"/api/v1/fos/studio/dump/plans/:id/apply":          func(w world) map[string]string { return map[string]string{"id": w.ids["m02_dump_plan"]} },
	"/api/v1/fos/studio/dump/plans/:id/undo":           func(w world) map[string]string { return map[string]string{"id": w.ids["m02_dump_plan"]} },
	"/api/v1/fos/studio/edits/:id":                     func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/approve":             func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/compare":             func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/files":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/handoff":             func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/notes":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/post-runs":           func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/posts":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/publish":             func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/publish/preview":     func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/rerender":            func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/revisions":           func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/seen":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/timeline":            func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/edits/:id/unapprove":           func(w world) map[string]string { return map[string]string{"id": w.ids["m02_edit"]} },
	"/api/v1/fos/studio/entries/:id":                   func(w world) map[string]string { return map[string]string{"id": w.ids["m02_entry"]} },
	"/api/v1/fos/studio/footage/shots/:id":             func(w world) map[string]string { return map[string]string{"id": w.ids["m02_shot"]} },
	"/api/v1/fos/studio/ideas/:id":                     func(w world) map[string]string { return map[string]string{"id": w.ids["m02_idea"]} },
	"/api/v1/fos/studio/ideas/:id/angles":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_idea"]} },
	"/api/v1/fos/studio/ideas/:id/angles/:run": func(w world) map[string]string {
		return map[string]string{"id": w.ids["m02_idea"], "run": w.ids["m02_angle_run"]}
	},
	"/api/v1/fos/studio/ideas/:id/angles/:run/pick": func(w world) map[string]string {
		return map[string]string{"id": w.ids["m02_idea"], "run": w.ids["m02_angle_run"]}
	},
	"/api/v1/fos/studio/ideas/:id/shoots": func(w world) map[string]string { return map[string]string{"id": w.ids["m02_idea"]} },
	// W09 ideas storage and the GladOS import runs.
	"/api/v1/fos/studio/ideas/:id/merge": func(w world) map[string]string { return map[string]string{"id": w.ids["m02_idea"]} },
	"/api/v1/fos/studio/ideas/:id/again": func(w world) map[string]string { return map[string]string{"id": w.ids["m02_idea"]} },
	"/api/v1/fos/studio/ideas/:id/links": func(w world) map[string]string { return map[string]string{"id": w.ids["m02_idea"]} },
	"/api/v1/fos/studio/imports/:id":     func(w world) map[string]string { return map[string]string{"id": w.ids["w09_import"]} },
	"/api/v1/fos/studio/ideas/:id/shoots/:shoot_id": func(w world) map[string]string {
		return map[string]string{"id": w.ids["m02_idea"], "shoot_id": w.ids["m02_shoot"]}
	},
	"/api/v1/fos/studio/jobs/:id":                        func(w world) map[string]string { return map[string]string{"id": w.ids["m02_job"]} },
	"/api/v1/fos/studio/jobs/:id/cancel":                 func(w world) map[string]string { return map[string]string{"id": w.ids["m02_job"]} },
	"/api/v1/fos/studio/jobs/:id/stream":                 func(w world) map[string]string { return map[string]string{"id": w.ids["m02_job"]} },
	"/api/v1/fos/studio/notes/:id":                       func(w world) map[string]string { return map[string]string{"id": w.ids["m02_note"]} },
	"/api/v1/fos/studio/notes/:id/reopen":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_note"]} },
	"/api/v1/fos/studio/notes/:id/resolve":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_note"]} },
	"/api/v1/fos/studio/photos/:id":                      func(w world) map[string]string { return map[string]string{"id": w.ids["m02_photo"]} },
	"/api/v1/fos/studio/post-runs/:id":                   func(w world) map[string]string { return map[string]string{"id": w.ids["m02_post_run"]} },
	"/api/v1/fos/studio/post-runs/:id/cancel":            func(w world) map[string]string { return map[string]string{"id": w.ids["m02_post_run"]} },
	"/api/v1/fos/studio/post-runs/:id/retry":             func(w world) map[string]string { return map[string]string{"id": w.ids["m02_post_run"]} },
	"/api/v1/fos/studio/posts/:id":                       func(w world) map[string]string { return map[string]string{"id": w.ids["m02_post"]} },
	"/api/v1/fos/studio/rules/:id":                       func(w world) map[string]string { return map[string]string{"id": w.ids["m02_rule"]} },
	"/api/v1/fos/studio/rules/:id/dismiss":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_rule"]} },
	"/api/v1/fos/studio/rules/:id/promote":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_rule"]} },
	"/api/v1/fos/studio/rules/:id/retire":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_rule"]} },
	"/api/v1/fos/studio/runs/:id":                        func(w world) map[string]string { return map[string]string{"id": w.ids["m02_run"]} },
	"/api/v1/fos/studio/runs/:id/answer":                 func(w world) map[string]string { return map[string]string{"id": w.ids["m02_run"]} },
	"/api/v1/fos/studio/shoots/:id":                      func(w world) map[string]string { return map[string]string{"id": w.ids["m02_shoot"]} },
	"/api/v1/fos/studio/shoots/:id/clips":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_shoot"]} },
	"/api/v1/fos/studio/shoots/:id/pass":                 func(w world) map[string]string { return map[string]string{"id": w.ids["m02_shoot"]} },
	"/api/v1/fos/studio/skills/:slug":                    func(w world) map[string]string { return map[string]string{"slug": w.ids["m02_skill"]} },
	"/api/v1/fos/studio/sources/:id":                     func(w world) map[string]string { return map[string]string{"id": w.ids["m02_source"]} },
	"/api/v1/fos/studio/sources/:id/scan":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_source"]} },
	"/api/v1/fos/studio/styles/:id":                      func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/approve":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/archive":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/fork":                 func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/media":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/restore":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/revise":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/sources":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"]} },
	"/api/v1/fos/studio/styles/:id/versions/:n/reject":   func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"], "n": "1"} },
	"/api/v1/fos/studio/styles/:id/versions/:n/unreject": func(w world) map[string]string { return map[string]string{"id": w.ids["m02_style"], "n": "1"} },
	"/api/v1/fos/studio/threads/:id/player":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_thread"]} },
	"/api/v1/fos/studio/threads/:id/read":                func(w world) map[string]string { return map[string]string{"id": w.ids["m02_thread"]} },
	"/api/v1/fos/studio/threads/:id/subject":             func(w world) map[string]string { return map[string]string{"id": w.ids["m02_thread"]} },
	"/api/v1/fos/studio/uploads/:id":                     func(w world) map[string]string { return map[string]string{"id": w.ids["m02_upload"]} },
	"/api/v1/fos/studio/uploads/:id/complete":            func(w world) map[string]string { return map[string]string{"id": w.ids["m02_upload"]} },
	"/api/v1/fos/studio/uploads/:id/parts/:n":            func(w world) map[string]string { return map[string]string{"id": w.ids["m02_upload"], "n": "1"} },
	"/api/v1/fos/studio/worker-presets/:id":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_preset"]} },
	"/api/v1/fos/studio/workers/:id":                     func(w world) map[string]string { return map[string]string{"id": w.ids["m02_worker"]} },
	"/api/v1/fos/studio/workers/:id/pause":               func(w world) map[string]string { return map[string]string{"id": w.ids["m02_worker"]} },
	"/api/v1/fos/studio/workers/:id/preset":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_worker"]} },
	"/api/v1/fos/studio/workers/:id/resize":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_worker"]} },
	"/api/v1/fos/studio/workers/:id/resume":              func(w world) map[string]string { return map[string]string{"id": w.ids["m02_worker"]} },
	// 2.2 P: a module id from the embedded registry, the same in every workspace.
	"/api/v1/fos/modules/:id": func(w world) map[string]string { return map[string]string{"id": "funnel"} },
	// 2.2 C: canvas spaces, layouts, notes and boards (migrations 300 to 304).
	// 2.2 T: terminal projects, workspaces and sessions (fixtureQueries t_*).
	"/api/v1/fos/terminals/projects/:id":                 func(w world) map[string]string { return map[string]string{"id": w.ids["t_project"]} },
	"/api/v1/fos/terminals/projects/:id/config-approval": func(w world) map[string]string { return map[string]string{"id": w.ids["t_project"]} },
	"/api/v1/fos/terminals/workspaces/:id":               func(w world) map[string]string { return map[string]string{"id": w.ids["t_workspace"]} },
	"/api/v1/fos/terminals/workspaces/:id/layout":        func(w world) map[string]string { return map[string]string{"id": w.ids["t_workspace"]} },
	"/api/v1/fos/terminals/sessions/:id":                 func(w world) map[string]string { return map[string]string{"id": w.ids["t_session"]} },
	"/api/v1/fos/terminals/sessions/:id/move-to-cloud":   func(w world) map[string]string { return map[string]string{"id": w.ids["t_session"]} },
	"/api/v1/fos/terminals/sessions/:id/mirror":          func(w world) map[string]string { return map[string]string{"id": w.ids["t_session"]} },
	"/api/v1/fos/terminals/presets/:id":                  func(w world) map[string]string { return map[string]string{"id": w.ids["t_preset"]} },
	"/api/v1/fos/canvas/:space_id":                       func(w world) map[string]string { return map[string]string{"space_id": w.ids["c_space"]} },
	"/api/v1/fos/canvas/:space_id/state":                 func(w world) map[string]string { return map[string]string{"space_id": w.ids["c_space"]} },
	"/api/v1/fos/canvas/:space_id/ops":                   func(w world) map[string]string { return map[string]string{"space_id": w.ids["c_space"]} },
	"/api/v1/fos/canvas/:space_id/trash":                 func(w world) map[string]string { return map[string]string{"space_id": w.ids["c_space"]} },
	"/api/v1/fos/canvas/:space_id/layouts":               func(w world) map[string]string { return map[string]string{"space_id": w.ids["c_space"]} },
	"/api/v1/fos/canvas/:space_id/viewport":              func(w world) map[string]string { return map[string]string{"space_id": w.ids["c_space"]} },
	"/api/v1/fos/canvas/:space_id/layouts/:id": func(w world) map[string]string {
		return map[string]string{"space_id": w.ids["c_space"], "id": w.ids["c_layout"]}
	},
	"/api/v1/fos/canvas/:space_id/layouts/:id/apply": func(w world) map[string]string {
		return map[string]string{"space_id": w.ids["c_space"], "id": w.ids["c_layout"]}
	},
	"/api/v1/fos/canvas/notes/:id": func(w world) map[string]string { return map[string]string{"id": w.ids["c_note"]} },
	"/api/v1/fos/canvas/notes/:id/blocks/:block_id": func(w world) map[string]string {
		return map[string]string{"id": w.ids["c_note"], "block_id": w.ids["c_block"]}
	},
	"/api/v1/fos/canvas/boards/:id/items": func(w world) map[string]string { return map[string]string{"id": w.ids["c_board"]} },
	"/api/v1/fos/canvas/boards/:id/items/:item_id": func(w world) map[string]string {
		return map[string]string{"id": w.ids["c_board"], "item_id": w.ids["c_item"]}
	},
}

// globalParams are routes whose path params name something global (a module,
// a step id) rather than a workspace row, so "B's ids from A" doesn't apply.
var globalParams = map[string]bool{
	// M03: names (a page, a line, a job) and ids that live in the Content Lab fork.
	"/api/v1/fos/lab/pages/:page":               true,
	"/api/v1/fos/lab/sheets/:kind/:id":          true,
	"/api/v1/fos/lab/sources/:id":               true,
	"/api/v1/fos/lab/posts/:id/exogenous":       true,
	"/api/v1/fos/lab/ideas/:id/state":           true,
	"/api/v1/fos/lab/ideas/:id/send-to-studio":  true,
	"/api/v1/fos/lab/scripts/:id":               true,
	"/api/v1/fos/lab/scripts/:id/restore":       true,
	"/api/v1/fos/lab/scripts/:id/judge":         true,
	"/api/v1/fos/lab/predictions/:id/void":      true,
	"/api/v1/fos/lab/tests/:id":                 true,
	"/api/v1/fos/lab/radar/events/:id":          true,
	"/api/v1/fos/lab/spend/lines/:line":         true,
	"/api/v1/fos/lab/schedule/:job":             true,
	"/api/v1/fos/settings/modules/:module":      true, // a module name
	"/api/v1/fos/modules/:id":                   true, // 2.2 P: a module id (the embedded registry)
	"/api/v1/fos/settings/setup/steps/:id/mark": true, // a bring-up step id
	"/api/v1/fos/brain/nodes/:slug/files":       true, // M07: an OE node slug, scoped by the workspace's own OE key
	// M04: a CRM record or Trakyo lead id, read live with the workspace's own key (never stored).
	"/api/v1/fos/funnel/journeys/:id":                 true,
	"/api/v1/fos/funnel/attribution/leads/:id/events": true,
	// M10 Connections: catalogue slugs and field names.
	"/api/v1/fos/connections/:slug":                true,
	"/api/v1/fos/connections/:slug/secrets":        true,
	"/api/v1/fos/connections/:slug/secrets/:field": true,
	"/api/v1/fos/connections/:slug/config":         true,
	"/api/v1/fos/connections/:slug/test":           true,
	"/api/v1/fos/connections/:slug/oauth/start":    true,
	"/api/v1/fos/connections/:slug/oauth":          true,
}

// fixtureQueries fill world.ids after tableSeeds: each returns one id (as
// text) for workspace $1.
var fixtureQueries = map[string]string{
	// W14: an upstream notification for the world's owner, linked into the world.
	"w14_notification": `INSERT INTO notifications (user_id, workspace_id, type, title, metadata) SELECT owner_id, id, 'fos.approval.requested', 'Approval needed', '{"href":"/approvals"}' FROM workspaces WHERE id = $1 RETURNING id::text`,
	// M03 Content Lab.
	"m03_run":       `SELECT id::text FROM fos_lab_runs WHERE workspace_id = $1 LIMIT 1`,
	"invite":        `SELECT id::text FROM fos_invites WHERE workspace_id = $1 LIMIT 1`,
	"department":    `SELECT id::text FROM fos_departments WHERE workspace_id = $1 LIMIT 1`,
	"owner_session": `SELECT s.id::text FROM session s JOIN workspaces w ON w.owner_id = s."userId" WHERE w.id = $1 LIMIT 1`,
	// 2.2 T (the tableSeeds rows).
	"t_project":   `SELECT id::text FROM fos_term_projects WHERE workspace_id = $1 LIMIT 1`,
	"t_workspace": `SELECT id::text FROM fos_term_workspaces WHERE workspace_id = $1 LIMIT 1`,
	"t_session":   `SELECT id::text FROM fos_term_sessions WHERE workspace_id = $1 LIMIT 1`,
	"t_preset":    `SELECT id::text FROM fos_term_presets WHERE workspace_id = $1 AND source = 'manual' LIMIT 1`,
	// M05 Agents and Chat.
	"m05_agent":   `SELECT id::text FROM fos_agents WHERE workspace_id = $1 AND slug = 'm05-seed'`,
	"m05_thread":  `SELECT id::text FROM fos_threads WHERE workspace_id = $1 AND kind = 'team'`,
	"m05_message": `SELECT id::text FROM fos_messages WHERE workspace_id = $1 LIMIT 1`,
	// 2.2 A: a plan and a window (the conductor routes' path params).
	"a22_plan":     `SELECT id::text FROM fos_conductor_plans WHERE workspace_id = $1 LIMIT 1`,
	"a22_window":   `SELECT id::text FROM fos_canvas_windows WHERE workspace_id = $1 LIMIT 1`,
	"m05_run":      `SELECT id::text FROM fos_agent_runs WHERE workspace_id = $1 LIMIT 1`,
	"m05_task":     `SELECT id::text FROM fos_agent_tasks WHERE workspace_id = $1 LIMIT 1`,
	"m05_schedule": `SELECT id::text FROM fos_agent_schedules WHERE workspace_id = $1 LIMIT 1`,
	"m05_person":   `SELECT id::text FROM fos_department_people WHERE workspace_id = $1 LIMIT 1`,
	// M07 Brain.
	"m07_ask":    `SELECT id::text FROM fos_brain_asks WHERE workspace_id = $1 LIMIT 1`,
	"m07_ingest": `SELECT id::text FROM fos_brain_ingests WHERE workspace_id = $1 LIMIT 1`,
	// W06 Brain: the department the mapping seed maps.
	"w06_mapped": `SELECT department_id::text FROM fos_brain_dept_map WHERE workspace_id = $1 LIMIT 1`,
	// M08 Skills.
	"m08_skill":  `SELECT slug FROM fos_skills WHERE workspace_id = $1 AND slug = 'm08-' || left(replace($1::text, '-', ''), 12)`,
	"m08_base":   `SELECT slug FROM fos_skills WHERE workspace_id = $1 AND slug LIKE 'm08e-%'`,
	"m08_sha":    `SELECT current_sha FROM fos_skills WHERE workspace_id = $1 AND slug = 'm08-' || left(replace($1::text, '-', ''), 12)`,
	"m08_import": `SELECT id::text FROM fos_skill_imports WHERE workspace_id = $1 LIMIT 1`,
	// M06 Compute and M11 Usage.
	"m06_computer": `SELECT id::text FROM fos_computers WHERE workspace_id = $1 ORDER BY created_at LIMIT 1`,
	"m11_budget":   `SELECT id::text FROM fos_budgets WHERE workspace_id = $1 ORDER BY created_at LIMIT 1`,
	// M02 Studio.
	"m02_action":    `SELECT id::text FROM fos_studio_actions WHERE workspace_id = $1 LIMIT 1`,
	"m02_angle_run": `SELECT id::text FROM fos_studio_angle_runs WHERE workspace_id = $1 LIMIT 1`,
	"m02_asset":     `SELECT id::text FROM fos_studio_assets WHERE workspace_id = $1 LIMIT 1`,
	"m02_clip":      `SELECT id::text FROM fos_studio_clips WHERE workspace_id = $1 LIMIT 1`,
	"m02_dump_plan": `SELECT id::text FROM fos_studio_dump_plans WHERE workspace_id = $1 LIMIT 1`,
	"m02_edit":      `SELECT id::text FROM fos_studio_edits WHERE workspace_id = $1 LIMIT 1`,
	"m02_entry":     `SELECT id::text FROM fos_studio_entries WHERE workspace_id = $1 LIMIT 1`,
	"m02_idea":      `SELECT id::text FROM fos_studio_ideas WHERE workspace_id = $1 ORDER BY created_at LIMIT 1`,
	"m02_job":       `SELECT id::text FROM fos_studio_jobs WHERE workspace_id = $1 LIMIT 1`,
	"m02_note":      `SELECT id::text FROM fos_studio_notes WHERE workspace_id = $1 LIMIT 1`,
	"m02_photo":     `SELECT id::text FROM fos_studio_photos WHERE workspace_id = $1 LIMIT 1`,
	"m02_post":      `SELECT id::text FROM fos_studio_posts WHERE workspace_id = $1 LIMIT 1`,
	"m02_post_run":  `SELECT id::text FROM fos_studio_post_runs WHERE workspace_id = $1 LIMIT 1`,
	"m02_preset":    `SELECT id::text FROM fos_studio_worker_presets WHERE workspace_id = $1 LIMIT 1`,
	"m02_rule":      `SELECT id::text FROM fos_studio_rules WHERE workspace_id = $1 LIMIT 1`,
	"m02_run":       `SELECT id::text FROM fos_studio_runs WHERE workspace_id = $1 LIMIT 1`,
	"m02_shoot":     `SELECT id::text FROM fos_studio_shoots WHERE workspace_id = $1 LIMIT 1`,
	"m02_shot":      `SELECT id::text FROM fos_studio_shots WHERE workspace_id = $1 LIMIT 1`,
	// W09 Studio: the GladOS import run.
	"w09_import":       `SELECT id::text FROM fos_import_runs WHERE workspace_id = $1 ORDER BY started_at LIMIT 1`,
	"m02_skill":        `SELECT slug FROM fos_studio_skills WHERE workspace_id = $1 LIMIT 1`,
	"m02_source":       `SELECT id::text FROM fos_studio_sources WHERE workspace_id = $1 ORDER BY created_at LIMIT 1`,
	"m02_style":        `SELECT id::text FROM fos_studio_styles WHERE workspace_id = $1 ORDER BY created_at LIMIT 1`,
	"m02_style_source": `SELECT id::text FROM fos_studio_style_sources WHERE workspace_id = $1 LIMIT 1`,
	"m02_thread":       `SELECT thread_id::text FROM fos_studio_threads WHERE workspace_id = $1 LIMIT 1`,
	"m02_upload":       `SELECT id::text FROM fos_studio_uploads WHERE workspace_id = $1 LIMIT 1`,
	"m02_worker":       `SELECT id::text FROM fos_studio_workers WHERE workspace_id = $1 LIMIT 1`,
	// M04 Funnel.
	"m04_magnet": `SELECT id::text FROM fos_lead_magnets WHERE workspace_id = $1 LIMIT 1`,
	// 2.2 C canvas: a layout with its space, a block with its note, an item with its board.
	"c_space":  `SELECT space_id::text FROM fos_canvas_layouts WHERE workspace_id = $1 LIMIT 1`,
	"c_layout": `SELECT id::text FROM fos_canvas_layouts WHERE workspace_id = $1 LIMIT 1`,
	"c_note":   `SELECT doc_id::text FROM fos_canvas_note_blocks WHERE workspace_id = $1 LIMIT 1`,
	"c_block":  `SELECT id::text FROM fos_canvas_note_blocks WHERE workspace_id = $1 LIMIT 1`,
	"c_board":  `SELECT board_id::text FROM fos_canvas_board_items WHERE workspace_id = $1 LIMIT 1`,
	"c_item":   `SELECT id::text FROM fos_canvas_board_items WHERE workspace_id = $1 LIMIT 1`,
}

// tableSeeds inserts one row per workspace into each fos_* table (as the
// connecting user, before any RLS). A table with no seed fails the suite.
// installTables are install-level fos_ tables with no workspace: no app role
// holds any privilege on them, which the loop below proves on the fos_app
// login. Each needs a reason.
var installTables = map[string]string{
	"fos_install_operator": "the install operator (W01-SEC-02b, migration 220): read and written only by SECURITY DEFINER functions",
	"fos_auth_challenges":  "one-time desktop sign-in codes (W01-SEC-05g, migration 225): read and written only by SECURITY DEFINER functions",

	// W01-SEC-06b, 06e (migration 226).
	"fos_auth_factors":        "MFA factors (W01-SEC-06b): read and written only by SECURITY DEFINER functions",
	"fos_auth_recovery_codes": "MFA recovery codes (W01-SEC-06b): read and written only by SECURITY DEFINER functions",
	"fos_auth_reauth":         "fresh sign-ins per session (W01-SEC-06e): read and written only by SECURITY DEFINER functions",
}

// sessionOnlyRoutes are public routes that take no credential besides the
// session and read no workspace's rows, each with why (W13).
var sessionOnlyRoutes = map[string]string{
	"GET /api/v1/fos/local/operator": "local operator mode for the caller and this launch (W13-11)",
	"GET /api/v1/fos/desktop/apps":   "which desktop apps this install's route table can serve (W13-06)",
}

// accountRoutes are public routes about the caller's own account (MFA and
// re-auth, W01-SEC-06b and 06e): a session, no workspace, no workspace's
// rows. Called with an empty body by a member, each answers one of these.
var accountRoutes = map[string][]int{
	"GET /api/v1/fos/account/mfa":                 {200},
	"POST /api/v1/fos/account/mfa/totp":           {409, 503}, // already enrolled (the seed) or no TOKEN_ENCRYPTION_KEY
	"POST /api/v1/fos/account/mfa/totp/confirm":   {400, 409},
	"DELETE /api/v1/fos/account/mfa/totp":         {204, 401}, // a fresh session removes its own factor
	"POST /api/v1/fos/account/mfa/recovery-codes": {200, 401},
	"POST /api/v1/fos/account/reauth":             {400, 503},
}

var tableSeeds = map[string]string{
	// W01-SEC-16a (migration 221): workspace rows of the security event log.
	"fos_security_events": `INSERT INTO fos_security_events (workspace_id, actor_kind, action, outcome) VALUES ($1, 'system', 'role_changed', 'ok')`,

	// M03 Content Lab (migrations 203 to 205).
	"fos_lab_lines":         `INSERT INTO fos_lab_lines (workspace_id, line, provider_kind, cap_cents) VALUES ($1, 'apify.sync', 'apify', 4600)`,
	"fos_lab_sync":          `INSERT INTO fos_lab_sync (workspace_id) VALUES ($1)`,
	"fos_lab_runs":          `INSERT INTO fos_lab_runs (workspace_id, line, kind, state, requested_by_kind) VALUES ($1, 'apify.sync', 'sync', 'done', 'system')`,
	"fos_lab_handoffs":      `INSERT INTO fos_lab_handoffs (workspace_id, cintel_idea_id, studio_idea_id) VALUES ($1, gen_random_uuid(), gen_random_uuid())`,
	"fos_service_links":     `INSERT INTO fos_service_links (workspace_id) VALUES ($1)`,
	"fos_workspace_secrets": `INSERT INTO fos_workspace_secrets (workspace_id, slug, name, ciphertext, nonce) VALUES ($1, 'oe', 'key', '\x00', '\x00')`,
	"fos_idempotency":       `INSERT INTO fos_idempotency (workspace_id, key, route, request_hash, response_status) VALUES ($1, 'k', 'POST /x', 'h', 200)`,
	"fos_activity":          `INSERT INTO fos_activity (workspace_id, actor_kind, topic, type) VALUES ($1, 'system', 'settings', 'seed')`,
	"fos_approvals":         `INSERT INTO fos_approvals (workspace_id, kind, action_class, requested_by_kind, expires_at) VALUES ($1, 'tenancy.kind', 'write', 'system', now() + interval '1 hour')`,
	// W14 (migration 275): one notice per workspace, on the approval the world requested.
	"fos_approval_notices":   `INSERT INTO fos_approval_notices (workspace_id, approval_id, user_id, notification_id) SELECT $1, id, 'seed', gen_random_uuid() FROM fos_approvals WHERE workspace_id = $1 AND kind = 'tenancy.kind' ORDER BY created_at LIMIT 1`,
	"fos_usage_events":       `INSERT INTO fos_usage_events (workspace_id, kind, unit) VALUES ($1, 'llm', 'tokens')`,
	"fos_budgets":            `INSERT INTO fos_budgets (workspace_id, scope_kind, cap_cents) VALUES ($1, 'workspace', 1000)`,
	"fos_spend_reservations": `INSERT INTO fos_spend_reservations (workspace_id, estimate_cents) VALUES ($1, 10)`,
	"fos_departments":        `INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, 'Seed', 'seed')`,
	"fos_modules":            `INSERT INTO fos_modules (workspace_id, module, enabled) VALUES ($1, 'studio', true)`,
	// 2.2 B (migration 332): one K6 event in the log.
	"fos_brain_events": `INSERT INTO fos_brain_events (workspace_id, id, type, at, body) VALUES ($1, gen_random_uuid(), 'graph.changed', now(), '{"type":"graph.changed","added":51,"removed":0}')`,
	// 2.2 B (migration 331): one person's Instrument prefs.
	"fos_instrument_prefs": `INSERT INTO fos_instrument_prefs (workspace_id, user_id, calm) VALUES ($1, 'seed', true)`,
	// 2.2 P (migration 345): the Apps drawer's pins.
	"fos_app_pins": `INSERT INTO fos_app_pins (workspace_id, user_id, module, position) VALUES ($1, 'seed', 'studio', 0)`,
	// 2.2 C (migrations 300 to 304). Map order is random, so each seed makes its
	// own parents; the path fixtures (c_*) take a layout, block and item with theirs.
	"fos_canvas_spaces":      `INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id) VALUES (gen_random_uuid(), $1, 'Seed space', 'seed-user')`,
	"fos_canvas_windows":     `WITH s AS (INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id) VALUES (gen_random_uuid(), $1, 'Seed windows', 'seed-user') RETURNING id) INSERT INTO fos_canvas_windows (id, workspace_id, space_id, kind, shareable, ref_type, ref_id, x, y, w, h, z, created_by_kind, created_by_id, updated_by_kind, updated_by_id) SELECT gen_random_uuid(), $1, id, 'notes', true, 'notes_doc', 'seed', 0, 0, 400, 480, 'a0', 'member', 'seed-user', 'member', 'seed-user' FROM s`,
	"fos_canvas_groups":      `WITH s AS (INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id) VALUES (gen_random_uuid(), $1, 'Seed groups', 'seed-user') RETURNING id) INSERT INTO fos_canvas_groups (id, workspace_id, space_id, name, z) SELECT gen_random_uuid(), $1, id, 'Seed', 'a0' FROM s`,
	"fos_canvas_layouts":     `WITH s AS (INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id) VALUES (gen_random_uuid(), $1, 'Seed layouts', 'seed-user') RETURNING id) INSERT INTO fos_canvas_layouts (id, workspace_id, space_id, name, created_by) SELECT gen_random_uuid(), $1, id, 'Seed', 'seed-user' FROM s`,
	"fos_canvas_viewports":   `WITH s AS (INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id) VALUES (gen_random_uuid(), $1, 'Seed viewports', 'seed-user') RETURNING id) INSERT INTO fos_canvas_viewports (workspace_id, space_id, user_id) SELECT $1, id, 'seed-user' FROM s`,
	"fos_canvas_notes":       `INSERT INTO fos_canvas_notes (id, workspace_id, title, created_by) VALUES (gen_random_uuid(), $1, 'Seed note', 'seed-user')`,
	"fos_canvas_note_blocks": `WITH n AS (INSERT INTO fos_canvas_notes (id, workspace_id, title, created_by) VALUES (gen_random_uuid(), $1, 'Seed blocks', 'seed-user') RETURNING id) INSERT INTO fos_canvas_note_blocks (id, workspace_id, doc_id, ord, kind, updated_by) SELECT gen_random_uuid(), $1, id, 'a0', 'p', 'seed-user' FROM n`,
	"fos_canvas_boards":      `INSERT INTO fos_canvas_boards (id, workspace_id, title, created_by) VALUES (gen_random_uuid(), $1, 'Seed board', 'seed-user')`,
	"fos_canvas_board_items": `WITH b AS (INSERT INTO fos_canvas_boards (id, workspace_id, title, created_by) VALUES (gen_random_uuid(), $1, 'Seed items', 'seed-user') RETURNING id) INSERT INTO fos_canvas_board_items (id, workspace_id, board_id, kind, data, z, updated_by) SELECT gen_random_uuid(), $1, id, 'text', '{"x":0,"y":0,"text":"seed"}', 'a0', 'seed-user' FROM b`,
	// 2.2 M (migration 310): one journal row on its own space.
	"fos_canvas_ops": `WITH s AS (INSERT INTO fos_canvas_spaces (id, workspace_id, name, owner_user_id, seq) VALUES (gen_random_uuid(), $1, 'Seed journal', 'seed-user', 1) RETURNING id) INSERT INTO fos_canvas_ops (workspace_id, space_id, seq, op_id, actor_kind, actor_id, ops) SELECT $1, id, 1, gen_random_uuid(), 'member', 'seed-user', '[{"k":"space.set","p":{"name":"Seed journal"}}]' FROM s`,
	// 2.2 T (migrations 320 to 326). Map order is random, so each seed makes its
	// own parents: an own_machine row, then a project, then a workspace.
	"fos_term_projects":         `WITH m AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting') RETURNING id) INSERT INTO fos_term_projects (id, workspace_id, machine_id, name, repo_path, created_by) SELECT gen_random_uuid(), $1, id, 'Seed project', '/Users/seed/repo', 'seed-user' FROM m`,
	"fos_term_workspaces":       `WITH m AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting') RETURNING id), p AS (INSERT INTO fos_term_projects (id, workspace_id, machine_id, name, repo_path, created_by) SELECT gen_random_uuid(), $1, id, 'Seed project', '/Users/seed/repo', 'seed-user' FROM m RETURNING id, machine_id) INSERT INTO fos_term_workspaces (id, workspace_id, project_id, machine_id, kind, path, name, created_by) SELECT gen_random_uuid(), $1, id, machine_id, 'local', '/Users/seed/repo', 'Seed workspace', 'seed-user' FROM p`,
	"fos_term_sessions":         `WITH m AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting') RETURNING id) INSERT INTO fos_term_sessions (id, workspace_id, transport, machine_id, title, created_by) SELECT gen_random_uuid(), $1, 'local', id, 'Seed terminal', 'seed-user' FROM m`,
	"fos_term_layouts":          `WITH m AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting') RETURNING id), p AS (INSERT INTO fos_term_projects (id, workspace_id, machine_id, name, repo_path, created_by) SELECT gen_random_uuid(), $1, id, 'Seed project', '/Users/seed/repo', 'seed-user' FROM m RETURNING id, machine_id), w AS (INSERT INTO fos_term_workspaces (id, workspace_id, project_id, machine_id, kind, path, name, created_by) SELECT gen_random_uuid(), $1, id, machine_id, 'local', '/Users/seed/repo', 'Seed workspace', 'seed-user' FROM p RETURNING id) INSERT INTO fos_term_layouts (workspace_id, term_workspace_id, state, created_by) SELECT $1, id, '{"version":1,"tabs":[],"activeTabId":null}', 'seed-user' FROM w`,
	"fos_term_presets":          `INSERT INTO fos_term_presets (id, workspace_id, source, label, command, created_by) VALUES (gen_random_uuid(), $1, 'manual', 'Seed preset', 'seed', 'seed-user')`,
	"fos_term_config_approvals": `WITH m AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting') RETURNING id), p AS (INSERT INTO fos_term_projects (id, workspace_id, machine_id, name, repo_path, created_by) SELECT gen_random_uuid(), $1, id, 'Seed project', '/Users/seed/repo', 'seed-user' FROM m RETURNING id, machine_id) INSERT INTO fos_term_config_approvals (workspace_id, project_id, config_sha256, sources, approved_by) SELECT $1, id, repeat('a', 64), '{orca.yaml}', 'seed-user' FROM p`,
	"fos_term_imports":          `WITH m AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting') RETURNING id) INSERT INTO fos_term_imports (workspace_id, machine_id, counts, created_by) SELECT $1, id, '{"orca": {"projects": 1}}', 'seed-user' FROM m`,
	// S-H-07 (migration 351): a pin needs this workspace's own_machine row and preset.
	"fos_harness_pins": `WITH m AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting') RETURNING id), p AS (INSERT INTO fos_term_presets (id, workspace_id, source, label, command, created_by) VALUES (gen_random_uuid(), $1, 'manual', 'Seed preset', 'seed', 'seed-user') RETURNING id) INSERT INTO fos_harness_pins (workspace_id, machine_id, preset_id, realpath, confirmed_by) SELECT $1, m.id, p.id, '/opt/homebrew/bin/seed', 'seed-user' FROM m, p`,
	// 2.2 A (migration 336): a cloud attempt on its own run.
	"fos_runner_attempts": `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'a22-attempts', 'Attempts') RETURNING id), r AS (INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status, runner) SELECT $1, id, 'dispatch', 'done', 'miosa' FROM a RETURNING id) INSERT INTO fos_runner_attempts (workspace_id, run_id, runner, attempt, finished_at, outcome) SELECT $1, id, 'miosa', 1, now(), 'ok' FROM r`,
	// W13 (migration 270): one local Canopy per install, so only the first
	// workspace seeded gets the row; canopy's TestCanopyInstancesRLS seeds it
	// in another account's workspace and reads it from this one.
	"fos_canopy_instances": `INSERT INTO fos_canopy_instances (workspace_id, mode, base_url, version, status, attached_by) SELECT $1, 'local', 'http://127.0.0.1:9190', 'seed', 'ready', 'seed' WHERE NOT EXISTS (SELECT 1 FROM fos_canopy_instances WHERE mode = 'local')`,
	// M10 Connections (migrations 172, 173).
	"fos_connection_status": `INSERT INTO fos_connection_status (workspace_id, slug, ok, checked_at, ok_at, cred_fp, fake) VALUES ($1, 'attio', true, now(), now(), '\x00000000000000000000000000000000', false)`,
	"fos_connection_config": `INSERT INTO fos_connection_config (workspace_id, slug, name, value) VALUES ($1, 'gohighlevel', 'GHL_LOCATION_ID', 'loc_seed')`,
	// M12 Settings (migrations 170, 171).
	"fos_workspace_profile": `INSERT INTO fos_workspace_profile (workspace_id, timezone) VALUES ($1, 'UTC')`,
	"fos_model_settings":    `INSERT INTO fos_model_settings (workspace_id) VALUES ($1)`,
	"fos_invites":           `INSERT INTO fos_invites (workspace_id, token_sha256, role, created_by, expires_at) VALUES ($1, sha256(gen_random_uuid()::text::bytea), 'member', 'seed', now() + interval '1 day')`,
	"fos_setup_checks":      `INSERT INTO fos_setup_checks (workspace_id, step_id, marked_by) VALUES ($1, 'manual.backup', 'seed')`,
	"fos_onboarding":        `INSERT INTO fos_onboarding (workspace_id) VALUES ($1)`,
	// M05 Agents and Chat (migrations 180 to 182). Map order is random, so each seed makes its own parents.
	"fos_agents":            `INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-seed', 'Seed agent')`,
	"fos_agent_tools":       `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-tools', 'Tools') RETURNING id) INSERT INTO fos_agent_tools (workspace_id, agent_id, tool_name) SELECT $1, id, 'seed_tool' FROM a`,
	"fos_department_people": `WITH dp AS (INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, 'People', 'm05-people') RETURNING id) INSERT INTO fos_department_people (workspace_id, department_id, user_id) SELECT $1, id, 'seed-user' FROM dp`,
	"fos_threads":           `INSERT INTO fos_threads (workspace_id, kind) VALUES ($1, 'team')`,
	"fos_messages":          `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-msgs', 'Msgs') RETURNING id), t AS (INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id) SELECT $1, 'direct', id, 'seed-user' FROM a RETURNING id) INSERT INTO fos_messages (workspace_id, thread_id, seq, role, author_user_id) SELECT $1, id, 1, 'user', 'seed-user' FROM t`,
	"fos_agent_runs":        `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-runs', 'Runs') RETURNING id) INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) SELECT $1, id, 'manual', 'done' FROM a`,
	"fos_run_steps":         `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-steps', 'Steps') RETURNING id), r AS (INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) SELECT $1, id, 'manual', 'done' FROM a RETURNING id) INSERT INTO fos_run_steps (workspace_id, run_id, seq, kind, status) SELECT $1, id, 1, 'llm', 'ok' FROM r`,
	// M05 P5 (migration 184).
	"fos_agent_tasks":     `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-tasks', 'Tasks') RETURNING id) INSERT INTO fos_agent_tasks (workspace_id, agent_id, owner_kind, title, created_by) SELECT $1, id, 'agent', 'Seed task', 'seed' FROM a`,
	"fos_agent_schedules": `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-sched', 'Sched') RETURNING id) INSERT INTO fos_agent_schedules (workspace_id, agent_id, prompt, cron, created_by) SELECT $1, id, 'Seed', '0 9 * * *', 'seed' FROM a`,
	"fos_deliverables":    `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-deliv', 'Deliv') RETURNING id), r AS (INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) SELECT $1, id, 'task', 'done' FROM a RETURNING id, agent_id) INSERT INTO fos_deliverables (workspace_id, run_id, agent_id, title, summary) SELECT $1, id, agent_id, 'Seed', 'Seed' FROM r`,
	"fos_broadcasts":      `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm05-bcast', 'Bcast') RETURNING id), t AS (INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id) SELECT $1, 'direct', id, 'seed-user' FROM a RETURNING id) INSERT INTO fos_broadcasts (workspace_id, thread_id, content, created_by) SELECT $1, id, 'Seed', 'seed' FROM t`,
	"fos_dispatches":      `INSERT INTO fos_dispatches (workspace_id, target_kind, target_id, request, receipt_text, receipt_href, created_by) VALUES ($1, 'agent', gen_random_uuid(), 'Seed', 'Sent', '/agents', 'seed')`,
	// 2.2 A (migration 335): the Conductor's prefs, plans and Acts on. Plans and
	// access are private through a direct conductor thread, so each seed makes one.
	"fos_conductor_prefs":  `INSERT INTO fos_conductor_prefs (workspace_id, user_id) VALUES ($1, 'seed-user')`,
	"fos_conductor_plans":  `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'a22-plans', 'Plans') RETURNING id), t AS (INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id, context_key) SELECT $1, 'direct', id, 'seed-user', 'space:' || gen_random_uuid() FROM a RETURNING id) INSERT INTO fos_conductor_plans (id, workspace_id, thread_id, space_id, mode, step_count, created_by) SELECT gen_random_uuid(), $1, id, gen_random_uuid(), 'do', 1, 'seed-user' FROM t`,
	"fos_conductor_access": `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'a22-access', 'Access') RETURNING id), t AS (INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id, context_key) SELECT $1, 'direct', id, 'seed-user', 'space:' || gen_random_uuid() FROM a RETURNING id) INSERT INTO fos_conductor_access (workspace_id, thread_id, window_id, level, granted_by) SELECT $1, id, gen_random_uuid(), 'read', 'seed-user' FROM t`,
	// M07 Brain (migrations 195 to 197).
	"fos_oe_snapshots":  `INSERT INTO fos_oe_snapshots (workspace_id, oe_status, signals) VALUES ($1, 'up', 1)`,
	"fos_brain_ingests": `INSERT INTO fos_brain_ingests (workspace_id, kind, title, status, error_code, error_message) VALUES ($1, 'text', 'Seed', 'failed', 'oe_failed', 'seed')`,
	"fos_brain_asks":    `INSERT INTO fos_brain_asks (workspace_id, user_id, question) VALUES ($1, 'seed-user', 'Seed?')`,
	// W06 Brain (migration 240).
	"fos_brain_dept_map": `WITH dp AS (INSERT INTO fos_departments (workspace_id, name, slug) VALUES ($1, 'Mapped', 'w06-mapped') RETURNING id) INSERT INTO fos_brain_dept_map (workspace_id, department_id, mode, oe_node_slug, set_by) SELECT $1, id, 'node', 'w06-seed', 'seed' FROM dp`,
	// M01 Home (migration 202). Prefs are private to their user, too.
	"fos_home_prefs": `INSERT INTO fos_home_prefs (workspace_id, user_id) VALUES ($1, 'seed-user')`,
	// W04 burn (migrations 230, 231): a pushed machine with one day and one official window.
	"fos_burn_machines": `INSERT INTO fos_burn_machines (workspace_id, name, source) VALUES ($1, 'w04-seed', 'push')`,
	"fos_burn_daily":    `WITH m AS (INSERT INTO fos_burn_machines (workspace_id, name, source) VALUES ($1, 'w04-daily', 'push') RETURNING id) INSERT INTO fos_burn_daily (workspace_id, machine_ref, plan, day, model, lane, input_tokens, output_tokens, cache_write_tokens, burn) SELECT $1, id, 'claude', '2026-11-20', 'claude-opus-4-5', 'terminal', 1, 2, 3, 6 FROM m`,
	"fos_burn_limits":   `WITH m AS (INSERT INTO fos_burn_machines (workspace_id, name, source) VALUES ($1, 'w04-limits', 'push') RETURNING id) INSERT INTO fos_burn_limits (workspace_id, machine_ref, plan, "window", used_pct, window_minutes) SELECT $1, id, 'codex', 'session', 12.5, 300 FROM m`,
	// W05 avatars (migration 235): a chosen avatar on the seed's own agent.
	"fos_agent_avatars": `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'w05-avatar', 'Avatar seed') RETURNING id) INSERT INTO fos_agent_avatars (workspace_id, agent_id, "character", palette, catalog_version, chosen_by) SELECT $1, id, 'orbit', 'cat-8', 1, 'seed' FROM a`,
	// 2.2 B creatures (migration 330): a picked swatch on the seed's own agent.
	"fos_agent_creatures": `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'b-creature', 'Creature seed') RETURNING id) INSERT INTO fos_agent_creatures (workspace_id, agent_id, seed, swatch, chosen_by) SELECT $1, id, 1, 2, 'seed' FROM a`,
	// M09 Blueprint (migration 209).
	"fos_blueprint_prefs": `INSERT INTO fos_blueprint_prefs (workspace_id, user_id, level) VALUES ($1, 'seed-user', 3)`,
	"fos_blueprint_asks":  `INSERT INTO fos_blueprint_asks (workspace_id, user_id, question, scope_label, answer, model) VALUES ($1, 'seed-user', 'Seed?', 'Seed', 'Seed.', 'stub')`,
	// M08 Skills (migrations 198, 199). Slugs carry the workspace id, so B's slug never names a row in A.
	"fos_skills":         `INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1::uuid, 'm08-' || left(replace($1::uuid::text, '-', ''), 12), 'Seed', 'Seed skill', 'General', 'Uncategorised', repeat('a', 64), 'api')`,
	"fos_skill_versions": `WITH s AS (INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1::uuid, 'm08v-' || left(replace($1::uuid::text, '-', ''), 12), 'Seed', 'Seed', 'General', 'Uncategorised', repeat('b', 64), 'api') RETURNING id) INSERT INTO fos_skill_versions (workspace_id, skill_id, sha, body) SELECT $1::uuid, id, repeat('b', 64), 'seed' FROM s`,
	"fos_agent_skills":   `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1::uuid, 'm08-link', 'Link') RETURNING id), s AS (INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1::uuid, 'm08l-' || left(replace($1::uuid::text, '-', ''), 12), 'Seed', 'Seed', 'General', 'Uncategorised', repeat('c', 64), 'api') RETURNING id) INSERT INTO fos_agent_skills (workspace_id, agent_id, skill_id) SELECT $1::uuid, a.id, s.id FROM a, s`,
	"fos_skill_deps":     `WITH s1 AS (INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1::uuid, 'm08d-' || left(replace($1::uuid::text, '-', ''), 12), 'Seed', 'Seed', 'General', 'Uncategorised', repeat('d', 64), 'api') RETURNING id), s2 AS (INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1::uuid, 'm08e-' || left(replace($1::uuid::text, '-', ''), 12), 'Seed', 'Seed', 'General', 'Uncategorised', repeat('e', 64), 'api') RETURNING id) INSERT INTO fos_skill_deps (workspace_id, skill_id, builds_on_id, source) SELECT $1::uuid, s1.id, s2.id, 'manual' FROM s1, s2`,
	"fos_skill_runs":     `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1::uuid, 'm08-runs', 'Runs') RETURNING id), r AS (INSERT INTO fos_agent_runs (workspace_id, agent_id, trigger, status) SELECT $1::uuid, id, 'manual', 'done' FROM a RETURNING id, agent_id), s AS (INSERT INTO fos_skills (workspace_id, slug, name, description, domain, group_name, current_sha, source) VALUES ($1::uuid, 'm08r-' || left(replace($1::uuid::text, '-', ''), 12), 'Seed', 'Seed', 'General', 'Uncategorised', repeat('f', 64), 'api') RETURNING id) INSERT INTO fos_skill_runs (workspace_id, skill_id, version_sha, agent_id, run_id) SELECT $1::uuid, s.id, repeat('f', 64), r.agent_id, r.id FROM r, s`,
	"fos_skill_imports":  `INSERT INTO fos_skill_imports (workspace_id, storage_prefix, expires_at) VALUES ($1, 'seed', now() + interval '1 hour')`,
	// W07 Skills (migration 244). View prefs are private to their user, too.
	"fos_skills_view_prefs": `INSERT INTO fos_skills_view_prefs (workspace_id, user_id) VALUES ($1, 'seed-user')`,
	// M06 Compute (migrations 174 to 178). Rows that need a computer make
	// their own, since map order is random.
	"fos_computers":             `INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Seed Mac', 'waiting')`,
	"fos_worker_tokens":         `WITH c AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Token seed', 'waiting') RETURNING id) INSERT INTO fos_worker_tokens (workspace_id, computer_id, token_hash, hint) SELECT $1, id, sha256(gen_random_uuid()::text::bytea), 'seed' FROM c`,
	"fos_computer_status_log":   `WITH c AS (INSERT INTO fos_computers (workspace_id, kind, name, status) VALUES ($1, 'own_machine', 'Log seed', 'running') RETURNING id) INSERT INTO fos_computer_status_log (workspace_id, computer_id, to_status, source) SELECT $1, id, 'running', 'heartbeat' FROM c`,
	"fos_compute_actions":       `INSERT INTO fos_compute_actions (workspace_id, action, actor_kind) VALUES ($1, 'start', 'system')`,
	"fos_compute_webhook_inbox": `INSERT INTO fos_compute_webhook_inbox (workspace_id, delivery_id, event) VALUES ($1, 'seed', 'seed')`,
	// M11 Usage ledger (migrations 200, 201).
	"fos_usage_rollups":        `INSERT INTO fos_usage_rollups (workspace_id, hour, kind, unit, dim_key) VALUES ($1, '2000-01-01', 'other', 'item', 'seed') ON CONFLICT DO NOTHING`,
	"fos_budget_alerts":        `WITH b AS (INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents) VALUES ($1, 'kind', 'apify', 1000) RETURNING id) INSERT INTO fos_budget_alerts (workspace_id, budget_id, period_start, level, spent_cents, cap_cents) SELECT $1, id, '2026-11-01', 'alert', 900, 1000 FROM b`,
	"fos_spend_estimates":      `INSERT INTO fos_spend_estimates (workspace_id, key) VALUES ($1, 'seed')`,
	"fos_credit_snapshots":     `INSERT INTO fos_credit_snapshots (workspace_id, state) VALUES ($1, 'not_set_up')`,
	"fos_usage_provider_marks": `INSERT INTO fos_usage_provider_marks (workspace_id, provider, ref) VALUES ($1, 'miosa', 'seed')`,
	"fos_billing_accounts":     `INSERT INTO fos_billing_accounts (workspace_id) VALUES ($1)`,
	"fos_billing_invoices":     `INSERT INTO fos_billing_invoices (workspace_id, stripe_invoice_id) VALUES ($1, 'in_seed')`,
	// M02 Studio (migrations 185 to 193). Each seed makes its own parents.
	"fos_studio_actions":          `INSERT INTO fos_studio_actions (workspace_id, tool, via, ok) VALUES ($1, 'seed', 'card', true)`,
	"fos_studio_angle_runs":       `WITH i AS (INSERT INTO fos_studio_ideas (workspace_id, title) VALUES ($1, 'Seed idea') RETURNING id) INSERT INTO fos_studio_angle_runs (workspace_id, idea_id) SELECT $1, id FROM i`,
	"fos_studio_assets":           `INSERT INTO fos_studio_assets (workspace_id, kind, name, storage_key) VALUES ($1, 'music', 'Seed asset', 'k')`,
	"fos_studio_clips":            `WITH s AS (INSERT INTO fos_studio_sources (workspace_id, kind, name) VALUES ($1, 'upload', 'Seed uploads') ON CONFLICT DO NOTHING RETURNING id), src AS (SELECT id FROM s UNION ALL SELECT id FROM fos_studio_sources WHERE workspace_id = $1 AND kind = 'upload' LIMIT 1), c AS (INSERT INTO fos_studio_clips (workspace_id, source_id, origin, storage_key, filename, media) SELECT $1, id, 'upload', 'k-' || gen_random_uuid(), 'seed.mp4', 'video' FROM src RETURNING id) SELECT 1`,
	"fos_studio_dump_plans":       `WITH s AS (INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'dump_folder', 'Seed dump', 'seedfolder0002') RETURNING id) INSERT INTO fos_studio_dump_plans (workspace_id, source_id, status) SELECT $1, id, 'proposed' FROM s`,
	"fos_studio_edit_shoots":      `WITH e AS (INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user') RETURNING id), sh AS (INSERT INTO fos_studio_shoots (workspace_id, title) VALUES ($1, 'Linked shoot') RETURNING id) INSERT INTO fos_studio_edit_shoots (workspace_id, edit_id, shoot_id) SELECT $1, e.id, sh.id FROM e, sh`,
	"fos_studio_edits":            `INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user')`,
	"fos_studio_entries":          `WITH i AS (INSERT INTO fos_studio_ideas (workspace_id, title) VALUES ($1, 'Seed idea') RETURNING id) INSERT INTO fos_studio_entries (workspace_id, idea_id, day, position, platforms) SELECT $1, id, '2000-01-01', 1, '{instagram}' FROM i`,
	"fos_studio_handoffs":         `INSERT INTO fos_studio_handoffs (workspace_id, action) VALUES ($1, 'passed')`,
	"fos_studio_idea_shoots":      `WITH i AS (INSERT INTO fos_studio_ideas (workspace_id, title) VALUES ($1, 'Seed idea') RETURNING id), sh AS (INSERT INTO fos_studio_shoots (workspace_id, title) VALUES ($1, 'Idea shoot') RETURNING id) INSERT INTO fos_studio_idea_shoots (workspace_id, idea_id, shoot_id) SELECT $1, i.id, sh.id FROM i, sh`,
	"fos_studio_ideas":            `INSERT INTO fos_studio_ideas (workspace_id, title) VALUES ($1, 'Seed idea')`,
	"fos_studio_jobs":             `INSERT INTO fos_studio_jobs (workspace_id, kind) VALUES ($1, 'smoke')`,
	"fos_studio_member_publishes": `WITH e AS (INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user') RETURNING id) INSERT INTO fos_studio_member_publishes (workspace_id, edit_id, platform, actor_user_id, caption_sha) SELECT $1, id, 'instagram', 'seed-user', repeat('0', 64) FROM e`,
	"fos_studio_notes":            `WITH e AS (INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user') RETURNING id) INSERT INTO fos_studio_notes (workspace_id, edit_id, version, body) SELECT $1, id, 1, 'Seed note' FROM e`,
	"fos_studio_oe_docs":          `WITH s AS (INSERT INTO fos_studio_sources (workspace_id, kind, name) VALUES ($1, 'upload', 'Seed uploads') ON CONFLICT DO NOTHING RETURNING id), src AS (SELECT id FROM s UNION ALL SELECT id FROM fos_studio_sources WHERE workspace_id = $1 AND kind = 'upload' LIMIT 1), c AS (INSERT INTO fos_studio_clips (workspace_id, source_id, origin, storage_key, filename, media) SELECT $1, id, 'upload', 'k-' || gen_random_uuid(), 'seed.mp4', 'video' FROM src RETURNING id) INSERT INTO fos_studio_oe_docs (workspace_id, clip_id, content_sha) SELECT $1, id, repeat('0', 64) FROM c`,
	"fos_studio_photos":           `WITH s AS (INSERT INTO fos_studio_sources (workspace_id, kind, name) VALUES ($1, 'upload', 'Seed uploads') ON CONFLICT DO NOTHING RETURNING id), src AS (SELECT id FROM s UNION ALL SELECT id FROM fos_studio_sources WHERE workspace_id = $1 AND kind = 'upload' LIMIT 1), c AS (INSERT INTO fos_studio_clips (workspace_id, source_id, origin, storage_key, filename, media) SELECT $1, id, 'upload', 'k-' || gen_random_uuid(), 'seed.jpg', 'photo' FROM src RETURNING id) INSERT INTO fos_studio_photos (workspace_id, clip_id) SELECT $1, id FROM c`,
	"fos_studio_pillars":          `INSERT INTO fos_studio_pillars (workspace_id, weekday) VALUES ($1, 0)`,
	"fos_studio_post_runs":        `WITH e AS (INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user') RETURNING id) INSERT INTO fos_studio_post_runs (workspace_id, edit_id, version, caption, platforms, idempotency_key) SELECT $1, id, 1, 'Seed', '{instagram}', 'seed' FROM e`,
	"fos_studio_posts":            `WITH e AS (INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user') RETURNING id) INSERT INTO fos_studio_posts (workspace_id, edit_id, platform, posted_on, source) SELECT $1, id, 'instagram', '2000-01-01', 'hand' FROM e`,
	"fos_studio_rule_events":      `INSERT INTO fos_studio_rule_events (workspace_id, rule_id, action) VALUES ($1, gen_random_uuid(), 'created')`,
	"fos_studio_rules":            `INSERT INTO fos_studio_rules (workspace_id, scope, body, source) VALUES ($1, 'universal', 'Seed rule', 'manual')`,
	"fos_studio_runs":             `INSERT INTO fos_studio_runs (workspace_id) VALUES ($1)`,
	"fos_studio_settings":         `INSERT INTO fos_studio_settings (workspace_id) VALUES ($1)`,
	"fos_studio_shoots":           `INSERT INTO fos_studio_shoots (workspace_id, title) VALUES ($1, 'Seed shoot')`,
	"fos_studio_shots":            `WITH s AS (INSERT INTO fos_studio_sources (workspace_id, kind, name) VALUES ($1, 'upload', 'Seed uploads') ON CONFLICT DO NOTHING RETURNING id), src AS (SELECT id FROM s UNION ALL SELECT id FROM fos_studio_sources WHERE workspace_id = $1 AND kind = 'upload' LIMIT 1), c AS (INSERT INTO fos_studio_clips (workspace_id, source_id, origin, storage_key, filename, media) SELECT $1, id, 'upload', 'k-' || gen_random_uuid(), 'seed.mp4', 'video' FROM src RETURNING id) INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms) SELECT $1, id, 0, 1000 FROM c`,
	"fos_studio_skill_versions":   `INSERT INTO fos_studio_skill_versions (workspace_id, slug, version) VALUES ($1, 'seed', '0123456789ab')`,
	"fos_studio_skills":           `INSERT INTO fos_studio_skills (workspace_id, slug, version) VALUES ($1, 'seed-' || left(md5($1::uuid::text), 8), '0123456789ab')`,
	"fos_studio_sources":          `INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'drive_folder', 'Seed folder', 'seedfolder0001')`,
	"fos_studio_style_sources":    `WITH st AS (INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status) VALUES ($1, 'seed-style-s', 'Seed style', 'short-form', '9:16', 'ready') RETURNING id) INSERT INTO fos_studio_style_sources (workspace_id, style_id, kind, url) SELECT $1, id, 'link', 'https://instagram.com/p/seed' FROM st`,
	"fos_studio_style_versions":   `WITH st AS (INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status) VALUES ($1, 'seed-style-v', 'Seed style', 'short-form', '9:16', 'ready') RETURNING id) INSERT INTO fos_studio_style_versions (workspace_id, style_id, number) SELECT $1, id, 1 FROM st`,
	"fos_studio_styles":           `INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status) VALUES ($1, 'seed-style', 'Seed style', 'short-form', '9:16', 'ready')`,
	"fos_studio_targets":          `INSERT INTO fos_studio_targets (workspace_id, platform, per_week) VALUES ($1, 'instagram', 0)`,
	"fos_studio_thread_refs":      `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm02-refs', 'Studio seed') RETURNING id), t AS (INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id, context_key) SELECT $1, 'direct', id, 'seed-user', 'studio:t:seed' FROM a RETURNING id) INSERT INTO fos_studio_thread_refs (workspace_id, thread_id, ref_kind, ref_id) SELECT $1, id, 'edit', 'seed' FROM t`,
	"fos_studio_threads":          `WITH a AS (INSERT INTO fos_agents (workspace_id, slug, name) VALUES ($1, 'm02-threads', 'Studio seed') RETURNING id), t AS (INSERT INTO fos_threads (workspace_id, kind, agent_id, owner_user_id, context_key) SELECT $1, 'direct', id, 'seed-user', 'studio:t:seed' FROM a RETURNING id) INSERT INTO fos_studio_threads (workspace_id, thread_id) SELECT $1, id FROM t`,
	"fos_studio_transcripts":      `WITH s AS (INSERT INTO fos_studio_sources (workspace_id, kind, name) VALUES ($1, 'upload', 'Seed uploads') ON CONFLICT DO NOTHING RETURNING id), src AS (SELECT id FROM s UNION ALL SELECT id FROM fos_studio_sources WHERE workspace_id = $1 AND kind = 'upload' LIMIT 1), c AS (INSERT INTO fos_studio_clips (workspace_id, source_id, origin, storage_key, filename, media) SELECT $1, id, 'upload', 'k-' || gen_random_uuid(), 'seed.mp4', 'video' FROM src RETURNING id) INSERT INTO fos_studio_transcripts (workspace_id, clip_id, t_in_ms, t_out_ms, text) SELECT $1, id, 0, 1000, 'seed' FROM c`,
	"fos_studio_upload_parts":     `WITH u AS (INSERT INTO fos_studio_uploads (workspace_id, purpose, name, size_bytes, parts_total, storage_key, created_by_kind, expires_at) VALUES ($1, 'asset', 'part.mp3', 1, 1, 'k', 'user', now() + interval '1 day') RETURNING id) INSERT INTO fos_studio_upload_parts (workspace_id, upload_id, n, size, etag) SELECT $1, id, 1, 1, 'e' FROM u`,
	"fos_studio_uploads":          `INSERT INTO fos_studio_uploads (workspace_id, purpose, name, size_bytes, parts_total, storage_key, created_by_kind, expires_at) VALUES ($1, 'footage', 'seed.mp4', 1, 1, 'k', 'user', now() + interval '1 day')`,
	"fos_studio_versions":         `WITH e AS (INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user') RETURNING id) INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, duration_s) SELECT $1, id, 1, 'k', 1 FROM e`,
	"fos_studio_worker_presets":   `INSERT INTO fos_studio_worker_presets (workspace_id, name, size) VALUES ($1, 'Seed preset', 'small')`,
	// W09 Studio (migrations 245, 249, 252).
	"fos_import_runs":       `INSERT INTO fos_import_runs (workspace_id, source, source_sha256, mode, actor) VALUES ($1, 'glados', repeat('0', 64), 'dry', 'seed')`,
	"fos_import_items":      `INSERT INTO fos_import_items (workspace_id, source, entity, source_id, target_table, target_id, source_sha) VALUES ($1, 'glados', 'styles', 'seed', 'fos_studio_styles', 'seed', repeat('0', 64))`,
	"fos_studio_asset_uses": `WITH a AS (INSERT INTO fos_studio_assets (workspace_id, kind, name, storage_key) VALUES ($1, 'sfx', 'Seed use', 'k') RETURNING id), e AS (INSERT INTO fos_studio_edits (workspace_id, name, format, owner_user_id) VALUES ($1, 'Seed edit', 'short-form', 'seed-user') RETURNING id) INSERT INTO fos_studio_asset_uses (workspace_id, asset_id, edit_id) SELECT $1, a.id, e.id FROM a, e`,
	"fos_studio_idea_links": `WITH i AS (INSERT INTO fos_studio_ideas (workspace_id, title) VALUES ($1, 'Seed linked idea') RETURNING id) INSERT INTO fos_studio_idea_links (workspace_id, idea_id, kind, ref, role) SELECT $1, id, 'thread', 'seed', 'origin' FROM i`,
	"fos_studio_idea_oe":    `WITH i AS (INSERT INTO fos_studio_ideas (workspace_id, title) VALUES ($1, 'Seed indexed idea') RETURNING id) INSERT INTO fos_studio_idea_oe (workspace_id, idea_id, content_sha) SELECT $1, id, repeat('0', 64) FROM i`,
	"fos_studio_workers":    `WITH c AS (INSERT INTO fos_computers (workspace_id, kind, role, name, status) VALUES ($1, 'own_machine', 'studio_worker', 'Studio seed', 'waiting') RETURNING id) INSERT INTO fos_studio_workers (workspace_id, computer_id, kind) SELECT $1, id, 'mac' FROM c`,
	// M04 Funnel.
	"fos_funnel_settings":   `INSERT INTO fos_funnel_settings (workspace_id) VALUES ($1)`,
	"fos_funnel_stage_maps": `INSERT INTO fos_funnel_stage_maps (workspace_id, source, external_stage, stage) VALUES ($1, 'attio', 'Seed stage', 'engaged')`,
	"fos_lead_magnets":      `INSERT INTO fos_lead_magnets (workspace_id, name, offer, destination) VALUES ($1, 'Seed magnet', 'A seed', 'email')`,
	"fos_funnel_daily":      `INSERT INTO fos_funnel_daily (workspace_id, day, source, stage, lane, count) VALUES ($1, '2000-01-01', 'attio', 'engaged', 'crm', 1)`,
	// W01-SEC-10a and W12 (migrations 223, 266, 267). The tenancy workspaces
	// are real, so the flag seed says so (is_demo false); the demo-only
	// tables take a row only for a demo workspace, so their seeds name the
	// seed workspace's own demo workspace (made by fos_demo_create in
	// seedDemoFor) and are checked there.
	"fos_workspace_flags": `INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) VALUES ($1, false, 'seed') ON CONFLICT DO NOTHING`,
	"fos_demo_links":      `INSERT INTO fos_demo_links (workspace_id, demo_workspace_id, owner_user_id) SELECT $1, gen_random_uuid(), owner_id FROM workspaces WHERE id = $1 ON CONFLICT DO NOTHING`,
	"fos_demo_state":      `WITH w AS (INSERT INTO workspaces (name, slug, owner_id) SELECT 'Seed state', 'seed-state-' || left(md5(random()::text), 12), owner_id FROM workspaces WHERE id = $1 RETURNING id), f AS (INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) SELECT id, true, 'seed' FROM w RETURNING workspace_id) INSERT INTO fos_demo_state (workspace_id, world_version, seed, as_of, status) SELECT workspace_id, 1, 1, current_date, 'ready' FROM f`,
	"fos_demo_fake_state": `WITH w AS (INSERT INTO workspaces (name, slug, owner_id) SELECT 'Seed fakes', 'seed-fakes-' || left(md5(random()::text), 12), owner_id FROM workspaces WHERE id = $1 RETURNING id), f AS (INSERT INTO fos_workspace_flags (workspace_id, is_demo, created_by) SELECT id, true, 'seed' FROM w RETURNING workspace_id) INSERT INTO fos_demo_fake_state (workspace_id, fake, key, value) SELECT workspace_id, 'miosa', 'seed', '{}' FROM f`,
}

func newSuiteEnv(t *testing.T, extra func(api *gin.RouterGroup, d *platform.Deps)) *suiteEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	pool := fostest.DB(t)
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	cfg.SecretKey = "tenancy-secret"
	d := founderos.Build(cfg, fostest.AppFor(t, pool), nil)
	// Upstream's login, as Boot sets it: the W14 notifier reads upstream's
	// notifications table with it (fos_app holds no grant there).
	d.Upstream = fostest.UpstreamFor(t, pool)
	machines := platform.NewFakeMachines()
	d.Machines = machines
	if err := d.Approvals.RegisterKind(platform.ApprovalKind{Name: "tenancy.kind", Class: platform.ClassWrite}); err != nil {
		t.Fatal(err)
	}
	e := gin.New()
	auth := middleware.AuthMiddleware(fostest.UpstreamFor(t, pool))
	// Upstream registers twice; FounderOS must mount only on /api/v1.
	founderos.RegisterRoutes(e.Group("/api"), auth, d)
	api := e.Group("/api/v1")
	founderos.RegisterRoutes(api, auth, d)
	if extra != nil {
		extra(api, d)
	}
	s := &suiteEnv{pool: pool, d: d, engine: e}
	s.a = s.world(t, "A", machines)
	s.b = s.world(t, "B", machines)
	return s
}

func (s *suiteEnv) world(t *testing.T, name string, machines *platform.FakeMachines) world {
	t.Helper()
	w := world{owner: fostest.NewUser(t, s.pool, "ten-"+name+"-owner"), ids: map[string]string{}}
	w.ws = fostest.NewWorkspace(t, s.pool, w.owner, "tenancy "+name)
	w.member = fostest.NewUser(t, s.pool, "ten-"+name+"-member")
	w.viewer = fostest.NewUser(t, s.pool, "ten-"+name+"-viewer")
	w.stranger = fostest.NewUser(t, s.pool, "ten-"+name+"-stranger")
	fostest.AddMember(t, s.pool, w.ws, w.member, "member")
	fostest.AddMember(t, s.pool, w.ws, w.viewer, "viewer")
	w.machineToken = machines.Add(platform.Machine{WorkspaceID: w.ws, Name: name, Kind: "own_machine", Role: "studio_worker"})
	ctx := platform.WithScope(context.Background(), platform.Scope{WorkspaceID: w.ws, Actor: platform.ActorAgent, ActorID: "tenancy"})
	ap, err := s.d.Approvals.Request(ctx, platform.ApprovalRequest{Kind: "tenancy.kind", Summary: "tenancy " + name})
	if err != nil {
		t.Fatal(err)
	}
	w.ids["approval"] = ap.ID.String()
	for table, q := range tableSeeds {
		if _, err := s.pool.Exec(context.Background(), q, w.ws); err != nil {
			t.Fatalf("seed %s: %v", table, err)
		}
	}
	w.ids["owner_user"], w.ids["member_user"] = w.owner.ID, w.member.ID
	for name, q := range fixtureQueries {
		var id string
		if err := s.pool.QueryRow(context.Background(), q, w.ws).Scan(&id); err != nil {
			t.Fatalf("fixture %s: %v", name, err)
		}
		w.ids[name] = id
	}
	return w
}

type probe struct {
	method, path string
	user         *fostest.User
	ws           uuid.UUID
	bearer       string
}

func (s *suiteEnv) send(p probe) int {
	var body *bytes.Reader
	if p.method != http.MethodGet && p.method != http.MethodHead {
		b, _ := json.Marshal(map[string]string{"reason": "tenancy probe"})
		body = bytes.NewReader(b)
	} else {
		body = bytes.NewReader(nil)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req := httptest.NewRequest(p.method, p.path, body).WithContext(ctx)
	req.Header.Set("Content-Type", "application/json")
	if p.user != nil {
		req.AddCookie(p.user.Cookie())
	}
	if p.ws != uuid.Nil {
		req.Header.Set(platform.WorkspaceHeader, p.ws.String())
	}
	if p.bearer != "" {
		req.Header.Set("Authorization", "Bearer "+p.bearer)
	}
	w := httptest.NewRecorder()
	s.engine.ServeHTTP(w, req)
	return w.Code
}

var paramRe = regexp.MustCompile(`[:*]([A-Za-z_]+)`)

func fill(path string, vals map[string]string) (string, []string) {
	var missing []string
	out := paramRe.ReplaceAllStringFunc(path, func(m string) string {
		v, ok := vals[m[1:]]
		if !ok || v == "" {
			missing = append(missing, m)
			return uuid.NewString()
		}
		return v
	})
	return out, missing
}

func hasParams(path string) bool { return paramRe.MatchString(path) }

// check runs the whole suite and returns every violation.
func (s *suiteEnv) check(t *testing.T) []string {
	t.Helper()
	var v []string
	bad := func(format string, args ...any) { v = append(v, fmt.Sprintf(format, args...)) }

	routes := s.engine.Routes()
	sort.Slice(routes, func(i, j int) bool { return routes[i].Path+routes[i].Method < routes[j].Path+routes[j].Method })
	seen := 0
	for _, r := range routes {
		if strings.HasPrefix(r.Path, "/api/fos") {
			bad("%s %s: FounderOS route mounted on legacy /api", r.Method, r.Path)
			continue
		}
		if !platform.IsFounderOSPath(r.Path) {
			continue
		}
		seen++
		info, registered := s.d.Routes.Lookup(r.Method, r.Path)
		if !registered {
			bad("%s %s: not registered through platform.Routes (no declared gate)", r.Method, r.Path)
			info = platform.RouteInfo{Method: r.Method, Path: r.Path, Kind: kindOf(r.Path), MinRole: platform.RoleMember}
		}
		var fixA, fixB map[string]string
		if hasParams(r.Path) {
			f, ok := paramFixtures[r.Path]
			if !ok && info.Kind != platform.KindSigned {
				bad("%s %s: has path params but no tenancy fixture", r.Method, r.Path)
			}
			if ok {
				fixA, fixB = f(s.a), f(s.b)
			}
		}
		pathA, _ := fill(r.Path, fixA)
		pathB, _ := fill(r.Path, fixB)
		expect := func(name string, p probe, want ...int) {
			got := s.send(p)
			for _, w := range want {
				if got == w {
					return
				}
			}
			bad("%s %s: %s: got %d, want %v", r.Method, r.Path, name, got, want)
		}
		switch info.Kind {
		case platform.KindSession:
			expect("no session", probe{method: r.Method, path: pathA, ws: s.a.ws}, 401)
			expect("member of A asking for workspace B", probe{method: r.Method, path: pathB, user: &s.a.owner, ws: s.b.ws}, 404)
			expect("user who is in no workspace", probe{method: r.Method, path: pathA, user: &s.a.stranger, ws: s.a.ws}, 404)
			expect("no workspace header", probe{method: r.Method, path: pathA, user: &s.a.owner}, 400)
			expect("below minimum role (viewer)", probe{method: r.Method, path: pathA, user: &s.a.viewer, ws: s.a.ws}, 403)
			if info.MinRole > platform.RoleMember {
				expect("below minimum role (member)", probe{method: r.Method, path: pathA, user: &s.a.member, ws: s.a.ws}, 403)
			}
			if hasParams(r.Path) && !globalParams[r.Path] {
				expect("B's ids from workspace A", probe{method: r.Method, path: pathB, user: &s.a.owner, ws: s.a.ws}, 404)
			}
		case platform.KindPublic:
			if !platform.PublicRoutes[r.Method+" "+r.Path] {
				bad("%s %s: public route not on platform.PublicRoutes", r.Method, r.Path)
			}
			if want, ok := accountRoutes[r.Method+" "+r.Path]; ok && info.Session {
				// The caller's own account: never a workspace's rows.
				expect("public route without a session", probe{method: r.Method, path: pathA}, 401)
				expect("session, no workspace (own account)", probe{method: r.Method, path: pathA, user: &s.a.member}, want...)
			} else if info.Session && sessionOnlyRoutes[r.Method+" "+r.Path] != "" {
				// No credential and no workspace: the answer is about the
				// caller or the install, never a workspace's rows.
				expect("public route without a session", probe{method: r.Method, path: pathA}, 401)
				expect("session, no workspace", probe{method: r.Method, path: pathA, user: &s.a.member}, 200)
			} else if info.Session {
				expect("public route without a session", probe{method: r.Method, path: pathA}, 401)
				expect("bogus credential with a session", probe{method: r.Method, path: pathA, user: &s.a.member}, 404)
			} else {
				expect("bogus credential", probe{method: r.Method, path: pathA}, 404)
			}
		case platform.KindWorker:
			if compute.OpenWorkerRoutes[r.Method+" "+r.Path] {
				// A static, secret-free route (the install script): open to all.
				expect("open worker route without a token", probe{method: r.Method, path: pathA}, 200)
				break
			}
			expect("no machine token", probe{method: r.Method, path: pathA}, 401)
			expect("unknown machine token", probe{method: r.Method, path: pathA, bearer: "fosm_bogus"}, 401)
			expect("session cookie instead of token", probe{method: r.Method, path: pathA, user: &s.a.owner, ws: s.a.ws}, 401)
			if hasParams(r.Path) {
				expect("B's ids with A's machine token", probe{method: r.Method, path: pathB, bearer: s.a.machineToken}, 404)
			}
		case platform.KindSigned:
			garbage, _ := fill(r.Path, map[string]string{"token": "v1.bm9wZQ.1.sig"})
			expect("forged capability", probe{method: r.Method, path: garbage, user: &s.a.owner, ws: s.a.ws}, 403)
		case platform.KindHook:
			expect("unsigned webhook", probe{method: r.Method, path: pathA}, 400, 401, 403)
		}
	}
	if seen == 0 {
		bad("no FounderOS routes discovered")
	}

	// Raw queries as fos_app.
	ctx := context.Background()
	tables, err := s.pool.Query(ctx, `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'fos\_%' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for tables.Next() {
		var n string
		_ = tables.Scan(&n)
		names = append(names, n)
	}
	tables.Close()
	for _, tbl := range names {
		if why, ok := installTables[tbl]; ok {
			// No workspace column, no tenancy seed: fos_app can't touch it.
			app := fostest.AppFor(t, s.pool)
			var n int
			if err := app.QueryRow(ctx, `SELECT count(*) FROM `+tbl).Scan(&n); err == nil || !strings.Contains(err.Error(), "permission denied") {
				bad("install table %s: fos_app read it (%v); %s", tbl, err, why)
			}
			continue
		}
		if _, ok := tableSeeds[tbl]; !ok {
			bad("table %s: no tenancy seed", tbl)
			continue
		}
		var total int
		_ = s.pool.QueryRow(ctx, `SELECT count(*) FROM `+tbl).Scan(&total)
		noSetting, foreign := s.asApp(t, tbl, uuid.Nil), s.asApp(t, tbl, s.a.ws)
		if total == 0 {
			bad("table %s: seed wrote no rows", tbl)
		}
		if noSetting != 0 {
			bad("table %s: raw query as fos_app without app.workspace_id returned %d rows", tbl, noSetting)
		}
		if foreign != 0 {
			bad("table %s: workspace A's setting returned %d rows of other workspaces", tbl, foreign)
		}
	}
	return v
}

// asApp counts rows visible to fos_app; with ws set, counts rows NOT in ws.
func (s *suiteEnv) asApp(t *testing.T, table string, ws uuid.UUID) int {
	t.Helper()
	ctx := context.Background()
	// On FounderOS's own login (FOS_DATABASE_URL), as in production
	// (W01-SEC-03f): no SET ROLE, nothing to RESET back to.
	tx, err := fostest.AppFor(t, s.pool).Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	q := `SELECT count(*) FROM ` + table
	args := []any{}
	if ws != uuid.Nil {
		if _, err := tx.Exec(ctx, `SELECT set_config('app.workspace_id', $1, true)`, ws.String()); err != nil {
			t.Fatal(err)
		}
		q += ` WHERE workspace_id <> $1`
		args = append(args, ws)
	}
	var n int
	if err := tx.QueryRow(ctx, q, args...).Scan(&n); err != nil {
		t.Fatalf("%s as fos_app: %v", table, err)
	}
	return n
}

func kindOf(path string) platform.RouteKind {
	switch {
	case strings.HasPrefix(path, platform.PrefixWorker):
		return platform.KindWorker
	case strings.HasPrefix(path, platform.PrefixHooks):
		return platform.KindHook
	default:
		return platform.KindSession
	}
}

func TestTenancy(t *testing.T) {
	s := newSuiteEnv(t, nil)
	for _, v := range s.check(t) {
		t.Error(v)
	}
	if n := len(s.d.Routes.All()); n < 8 {
		t.Fatalf("only %d routes registered", n)
	}
}

// TestTenancySuiteCatchesUnguardedRoute proves the suite fails on routes that
// skip the gate: one mounted straight on gin under /api/v1/fos, and one
// registered through platform.Routes on a group without auth.
func TestTenancySuiteCatchesUnguardedRoute(t *testing.T) { unguardedRouteFails(t) }

// TestUnregisteredFosRouteFails is M12-B01's name for the same proof: any gin
// route under /api/v1/fos/ that bypassed the registry fails the suite, and a
// public route can't be registered unless it's on the explicit list.
func TestUnregisteredFosRouteFails(t *testing.T) {
	unguardedRouteFails(t)
	defer func() {
		if recover() == nil {
			t.Fatal("HandlePublic accepted a route that isn't on platform.PublicRoutes")
		}
	}()
	s := newSuiteEnv(t, nil)
	s.d.Routes.HandlePublic(http.MethodPost, "/sneaky", false, platform.RouteOpt{}, func(c *gin.Context) {})
}

func unguardedRouteFails(t *testing.T) {
	s := newSuiteEnv(t, func(api *gin.RouterGroup, d *platform.Deps) {
		api.GET("/fos/unguarded/:id", func(c *gin.Context) { c.JSON(200, gin.H{"leak": c.Param("id")}) })
		d.Routes.Handle(api.Group("/fos/raw"), http.MethodGet, "/things", platform.RouteOpt{Role: platform.RoleMember}, func(c *gin.Context) {
			c.JSON(200, gin.H{"ok": true})
		})
	})
	got := strings.Join(s.check(t), "\n")
	for _, want := range []string{
		"GET /api/v1/fos/unguarded/:id: not registered through platform.Routes",
		"GET /api/v1/fos/unguarded/:id: has path params but no tenancy fixture",
		"GET /api/v1/fos/unguarded/:id: member of A asking for workspace B: got 200",
		"GET /api/v1/fos/raw/things: member of A asking for workspace B: got 401",
	} {
		if !strings.Contains(got, want) {
			t.Errorf("suite missed %q\nviolations:\n%s", want, got)
		}
	}
}
