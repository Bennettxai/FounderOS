package brain

import (
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Register mounts M07's routes (§5.2) and its agent tools (§7). Every role
// may read, search, ask and ingest; retrying someone else's failed ingest
// needs manager, which RetryIngest checks per row (§5.1). W06 adds focus,
// learned, coverage and the mapping (member read; mapping writes owner
// only), and the brain views' skill cap.
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := From(d)
	if s == nil {
		s = Attach(d)
	}
	h := &handlers{s: s}
	type rt = platform.R
	min, owner := platform.RoleMember, platform.RoleOwner
	read, write := platform.ClassRead, platform.ClassWrite
	g := r.Group("/brain")
	for _, x := range []struct {
		r rt
		h gin.HandlerFunc
	}{
		{rt{Method: http.MethodGet, Path: "/state", Perm: "brain.state.read", Min: min, Class: read}, h.state},
		{rt{Method: http.MethodGet, Path: "/stats", Perm: "brain.stats.read", Min: min, Class: read}, h.stats},
		{rt{Method: http.MethodGet, Path: "/nodes", Perm: "brain.nodes.list", Min: min, Class: read}, h.nodes},
		{rt{Method: http.MethodGet, Path: "/nodes/:slug/files", Perm: "brain.node_files.list", Min: min, Class: read}, h.nodeFiles},
		{rt{Method: http.MethodGet, Path: "/search", Perm: "brain.search.read", Min: min, Class: read}, h.search},
		{rt{Method: http.MethodGet, Path: "/read", Perm: "brain.read.read", Min: min, Class: read}, h.read},
		{rt{Method: http.MethodPost, Path: "/asks", Perm: "brain.asks.create", Min: min, Class: write, Idempotent: true}, h.createAsk},
		{rt{Method: http.MethodGet, Path: "/asks", Perm: "brain.asks.list", Min: min, Class: read}, h.listAsks},
		{rt{Method: http.MethodGet, Path: "/asks/:id", Perm: "brain.asks.get", Min: min, Class: read}, h.getAsk},
		{rt{Method: http.MethodGet, Path: "/asks/:id/stream", Perm: "brain.ask_stream.read", Min: min, Class: read}, h.streamAsk},
		{rt{Method: http.MethodPost, Path: "/asks/:id/cancel", Perm: "brain.asks.cancel", Min: min, Class: write, Idempotent: true}, h.cancelAsk},
		{rt{Method: http.MethodPost, Path: "/ingest/text", Perm: "brain.ingest_text.create", Min: min, Class: write, Idempotent: true}, h.ingestText},
		{rt{Method: http.MethodPost, Path: "/ingest/file", Perm: "brain.ingest_file.create", Min: min, Class: write, Idempotent: true}, h.ingestFile},
		{rt{Method: http.MethodPost, Path: "/ingest/url", Perm: "brain.ingest_url.create", Min: min, Class: write, Idempotent: true}, h.ingestURL},
		{rt{Method: http.MethodGet, Path: "/ingests", Perm: "brain.ingests.list", Min: min, Class: read}, h.listIngests},
		{rt{Method: http.MethodPost, Path: "/ingests/:id/retry", Perm: "brain.ingests.retry", Min: min, Class: write, Idempotent: true}, h.retryIngest},
		// W06 (W06-17 to W06-21, W06-54).
		{rt{Method: http.MethodGet, Path: "/focus/:department_id", Perm: "brain.focus.read", Min: min, Class: read}, h.focus},
		{rt{Method: http.MethodGet, Path: "/learned", Perm: "brain.learned.list", Min: min, Class: read}, h.learned},
		{rt{Method: http.MethodGet, Path: "/coverage", Perm: "brain.coverage.read", Min: min, Class: read}, h.coverage},
		{rt{Method: http.MethodGet, Path: "/mapping", Perm: "brain.mapping.list", Min: min, Class: read}, h.mapping},
		{rt{Method: http.MethodPut, Path: "/mapping/:department_id", Perm: "brain.mapping.update", Min: owner, Class: write, Idempotent: true}, h.setMapping},
		{rt{Method: http.MethodDelete, Path: "/mapping/:department_id", Perm: "brain.mapping.delete", Min: owner, Class: write}, h.clearMapping},
	} {
		x.r.Module = Module
		d.Routes.Route(g, x.r, x.h)
	}
	registerTools(d, s)
	registerSkillCap(d)
}
