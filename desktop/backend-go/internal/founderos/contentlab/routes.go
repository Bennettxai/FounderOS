package contentlab

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// route is one /api/v1/fos/lab route: its gate, its handler and its
// contract shapes (contract.go writes docs/founderos/openapi/contentlab.yaml
// from this table, so routes and contract can't drift).
type route struct {
	M, P   string
	Min    platform.Role
	Class  platform.ActionClass
	Idem   bool
	Sum    string
	Body   string   // request schema name ("" none)
	Resp   string   // 2xx schema name ("" none)
	Status int      // 2xx (default 200)
	Errs   []int    // extra error statuses
	Query  []string // query params
	SSE    bool
	h      func(*handlers, *gin.Context)
}

const (
	member  = platform.RoleMember
	manager = platform.RoleManager
	admin   = platform.RoleAdmin
	read    = platform.ClassRead
	write   = platform.ClassWrite
	spend   = platform.ClassSpend
	destroy = platform.ClassDestroy
)

var pageQuery = []string{"sample", "period", "platform", "class", "state", "event", "days", "dual_high", "mine", "format", "quadrant", "creator", "cursor", "limit", "idea", "group"}

func routes() []route {
	return []route{
		{M: "GET", P: "/status", Min: member, Class: read, Sum: "Content Lab service, capabilities and mode", Resp: "LabStatus", h: (*handlers).status},
		{M: "GET", P: "/pages/:page", Min: member, Class: read, Sum: "A page view model (today, radar, breakouts, playbook, ideas, ledger). Without the service or the Apify key it is the page shell: 200, every section not_configured with its Set up href, every Num null with the text Not configured (W10-21)", Resp: "LabPageView", Errs: []int{502}, Query: pageQuery, h: (*handlers).page},
		{M: "GET", P: "/sheets/:kind/:id", Min: member, Class: read, Sum: "A sheet view model (post, event, idea, script, test)", Resp: "LabSheetView", Errs: []int{502, 503}, Query: []string{"sample", "ver"}, h: (*handlers).sheet},
		{M: "GET", P: "/ask", Min: member, Class: read, Sum: "Ask the Lab (deterministic, cited)", Resp: "LabAskView", Errs: []int{502, 503}, Query: []string{"q", "sample"}, h: (*handlers).ask},
		{M: "GET", P: "/setup", Min: member, Class: read, Sum: "Setup: key states, spend lines and the fork's setup view", Resp: "LabSetup", Errs: []int{502, 503}, Query: []string{"sample"}, h: (*handlers).setup},
		{M: "GET", P: "/sources", Min: member, Class: read, Sum: "Sources", Resp: "LabSourceList", Errs: []int{502, 503}, Query: []string{"kind", "platform", "limit", "cursor", "sample"}, h: (*handlers).sources},
		{M: "POST", P: "/sources", Min: manager, Class: write, Idem: true, Sum: "Add a source", Body: "LabSourceIn", Resp: "LabSource", Status: 201, Errs: []int{409, 502, 503}, h: (*handlers).addSource},
		{M: "POST", P: "/sources/bulk", Min: manager, Class: write, Sum: "Add sources from pasted lines", Body: "LabBulkIn", Resp: "LabBulkOut", Errs: []int{502, 503}, h: (*handlers).bulk},
		{M: "PATCH", P: "/sources/:id", Min: manager, Class: write, Sum: "Change a source", Body: "LabSourcePatch", Resp: "LabSource", Errs: []int{502, 503}, h: (*handlers).patchSource},
		{M: "DELETE", P: "/sources/:id", Min: manager, Class: destroy, Sum: "Stop tracking a source (keep_posts=false deletes its posts after a confirm)", Resp: "LabSourceDeleted", Errs: []int{412, 502, 503}, Query: []string{"keep_posts", "confirm"}, h: (*handlers).removeSource},
		{M: "POST", P: "/runs/plan", Min: manager, Class: read, Sum: "Plan a run: the estimate and the line's month use", Body: "LabRunBody", Resp: "LabPlan", Errs: []int{409, 502, 503}, h: (*handlers).plan},
		{M: "POST", P: "/runs", Min: manager, Class: spend, Idem: true, Sum: "Start a costed run through the spend gate", Body: "LabRunBody", Resp: "LabRunStarted", Status: 202, Errs: []int{409, 412, 502, 503}, h: (*handlers).start},
		{M: "GET", P: "/runs", Min: member, Class: read, Sum: "Runs", Resp: "LabRunList", Query: []string{"state", "limit"}, h: (*handlers).runs},
		{M: "GET", P: "/runs/:id", Min: member, Class: read, Sum: "Run progress", Resp: "LabRunProgress", Errs: []int{502, 503}, h: (*handlers).run},
		{M: "GET", P: "/runs/:id/stream", Min: member, Class: read, SSE: true, Sum: "Run progress as server-sent events (Last-Event-ID resumes)", h: (*handlers).stream},
		{M: "POST", P: "/runs/:id/stop", Min: manager, Class: write, Sum: "Stop a run", Resp: "LabRunStopped", Errs: []int{409, 502, 503}, h: (*handlers).stop},
		{M: "POST", P: "/posts/:id/exogenous", Min: manager, Class: write, Sum: "Mark an outside push (owned posts only)", Body: "LabExoIn", Resp: "LabExoOut", Errs: []int{409, 502, 503}, h: (*handlers).exo},
		{M: "DELETE", P: "/posts/:id/exogenous", Min: manager, Class: write, Sum: "Clear an outside push", Resp: "LabExoOut", Errs: []int{502, 503}, h: (*handlers).unexo},
		{M: "POST", P: "/ideas", Min: manager, Class: spend, Idem: true, Sum: "Generate ideas (spend), make one from an event (spend) or create one (write)", Body: "LabIdeaBody", Resp: "LabIdeaResult", Status: 201, Errs: []int{409, 412, 422, 502, 503}, h: (*handlers).ideas},
		{M: "POST", P: "/ideas/:id/state", Min: manager, Class: write, Sum: "Open, use or dismiss an idea", Body: "LabIdeaState", Resp: "LabIdeaStateOut", Errs: []int{502, 503}, h: (*handlers).ideaState},
		{M: "POST", P: "/ideas/:id/send-to-studio", Min: manager, Class: write, Idem: true, Sum: "Send an idea to Studio once (a second call returns the same Studio idea)", Resp: "LabSent", Status: 201, Errs: []int{409, 502, 503}, h: (*handlers).sendToStudio},
		{M: "POST", P: "/scripts", Min: manager, Class: spend, Idem: true, Sum: "Write a script (spend)", Body: "LabScriptBody", Resp: "LabScriptWritten", Status: 202, Errs: []int{409, 412, 502, 503}, h: (*handlers).writeScript},
		{M: "PATCH", P: "/scripts/:id", Min: manager, Class: write, Sum: "Save a hand edit (a stale base is 409)", Body: "LabScriptPatch", Resp: "LabVersion", Errs: []int{409, 502, 503}, h: (*handlers).patchScript},
		{M: "POST", P: "/scripts/:id/restore", Min: manager, Class: write, Sum: "Restore a version as a new one", Body: "LabRestore", Resp: "LabVersion", Errs: []int{502, 503}, h: (*handlers).restore},
		{M: "POST", P: "/scripts/:id/judge", Min: manager, Class: spend, Sum: "Pairwise hook judge (spend)", Body: "LabJudgeBody", Resp: "LabJudged", Status: 202, Errs: []int{409, 412, 502, 503}, h: (*handlers).judge},
		{M: "POST", P: "/predictions", Min: manager, Class: write, Sum: "Freeze a prediction or log an outside score", Body: "LabPredictionIn", Resp: "LabPredictionOut", Status: 201, Errs: []int{409, 502, 503}, h: (*handlers).predict},
		{M: "POST", P: "/predictions/:id/void", Min: manager, Class: write, Sum: "Void a prediction (a reason is required)", Body: "LabVoidIn", Resp: "LabVoidOut", Errs: []int{502, 503}, h: (*handlers).void},
		{M: "POST", P: "/tests", Min: manager, Class: write, Sum: "Log a test", Body: "LabTestIn", Resp: "LabTestOut", Status: 201, Errs: []int{502, 503}, h: (*handlers).test},
		{M: "PATCH", P: "/tests/:id", Min: manager, Class: write, Sum: "Change a test", Body: "LabTestPatch", Resp: "LabTestStateOut", Errs: []int{502, 503}, h: (*handlers).patchTest},
		{M: "POST", P: "/radar/events/:id", Min: manager, Class: write, Sum: "Dismiss, merge or rename a launch event", Body: "LabEventAction", Resp: "LabEventActionOut", Errs: []int{502, 503}, h: (*handlers).event},
		{M: "GET", P: "/spend", Min: member, Class: read, Sum: "Spend lines with caps, month use and thinning", Resp: "LabSpend", h: (*handlers).spend},
		{M: "PUT", P: "/spend/lines/:line", Min: admin, Class: write, Sum: "Change a line's cap or switch it", Body: "LabLinePatch", Resp: "LabLine", h: (*handlers).putLine},
		{M: "GET", P: "/schedule", Min: member, Class: read, Sum: "Jobs: free ones in the fork, money ones in Go", Resp: "LabSchedule", Errs: []int{502, 503}, h: (*handlers).schedule},
		{M: "PUT", P: "/schedule/:job", Min: admin, Class: write, Sum: "Switch a free job (money jobs answer 409)", Body: "LabScheduleIn", Resp: "LabScheduleRow", Errs: []int{409, 502, 503}, h: (*handlers).putSchedule},
	}
}

// Register mounts /api/v1/fos/lab and the Lab's agent tools.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	g := r.Group("/lab")
	for _, x := range routes() {
		d.Routes.Handle(g, x.M, x.P, platform.RouteOpt{Module: Module, Role: x.Min, Class: x.Class, Idempotent: x.Idem}, h.sampleGuard(x), func(c *gin.Context) { x.h(h, c) })
	}
	registerTools(d, s)
}

var _ = http.MethodGet
