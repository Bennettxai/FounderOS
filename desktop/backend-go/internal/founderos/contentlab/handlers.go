package contentlab

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/cintel"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type handlers struct{ s *Service }

// ReadOnly is the sample world's write refusal (§3.11).
const ReadOnly = "Sample data is a read-only preview. Connect Apify to work on real data."

// sampleGuard refuses every write with ?sample=1 (409) before the handler.
func (h *handlers) sampleGuard(r route) gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Query("sample") == "1" && r.M != http.MethodGet {
			platform.Fail(c, platform.Conflict("sample_read_only", ReadOnly))
			return
		}
		c.Next()
	}
}

func ctxOf(c *gin.Context) context.Context { return c.Request.Context() }

func sample(c *gin.Context) bool { return c.Query("sample") == "1" }

func raw(c *gin.Context, status int, b []byte) {
	c.Data(status, "application/json; charset=utf-8", b)
}

func out(c *gin.Context, status int, v any, err error) {
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(status, v)
}

func bind[T any](c *gin.Context) (T, bool) {
	var v T
	b, err := io.ReadAll(io.LimitReader(c.Request.Body, 1<<20))
	if err != nil {
		platform.Fail(c, platform.BadRequest("unreadable_body", "The request body couldn't be read."))
		return v, false
	}
	if len(strings.TrimSpace(string(b))) == 0 {
		b = []byte("{}")
	}
	if err := json.Unmarshal(b, &v); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_json", "The request body isn't valid JSON for this route."))
		return v, false
	}
	return v, true
}

func pathUUID(c *gin.Context, name string) (uuid.UUID, bool) {
	id, err := uuid.Parse(c.Param(name))
	if err != nil {
		platform.Fail(c, platform.NotFound())
		return uuid.Nil, false
	}
	return id, true
}

// forward sends a write to the fork and passes its status and body through.
func (h *handlers) forward(c *gin.Context, method, path string, q url.Values, body any, emit func(ctx context.Context, b []byte)) {
	ctx := ctxOf(c)
	res, err := h.s.call(ctx, method, path, q, body)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if res.Status >= 400 {
		platform.Fail(c, cintel.ForkError(res))
		return
	}
	if emit != nil {
		emit(ctx, res.Body)
	}
	if res.Status == http.StatusNoContent || len(res.Body) == 0 {
		c.Status(res.Status)
		return
	}
	raw(c, res.Status, res.Body)
}

func (h *handlers) status(c *gin.Context) {
	if sample(c) {
		c.JSON(200, Status{Service: ServiceState{State: "fake"}, Capabilities: map[string]string{"apify": "not_set_up", "gemini": "not_set_up", "stt": "not_set_up"}, Mode: "sample", Fakes: true})
		return
	}
	v, err := h.s.Status(ctxOf(c))
	out(c, 200, v, err)
}

var pages = map[string]bool{"today": true, "radar": true, "breakouts": true, "playbook": true, "ideas": true, "ledger": true}
var sheets = map[string]bool{"post": true, "event": true, "idea": true, "script": true, "test": true}

func passQuery(c *gin.Context, keep ...string) url.Values {
	q := url.Values{}
	for _, k := range keep {
		if v := c.Query(k); v != "" {
			q.Set(k, v)
		}
	}
	return q
}

func (h *handlers) page(c *gin.Context) {
	p := c.Param("page")
	if !pages[p] {
		platform.Fail(c, platform.NotFound())
		return
	}
	if sample(c) {
		b, err := Sample("page", p, "")
		if err != nil {
			platform.Fail(c, err)
			return
		}
		raw(c, 200, b)
		return
	}
	q := passQuery(c, pageQuery[1:]...)
	b, err := h.s.pageOrShell(ctxOf(c), func() (json.RawMessage, error) { return h.s.Raw(ctxOf(c), "/internal/v1/pages/"+p, q) }, p, q)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if p == "ideas" || p == "today" {
		b = h.s.markSent(ctxOf(c), b)
	}
	raw(c, 200, b)
}

// markSent overlays Go's handoffs on the Ideas page (Go owns them, §4.1).
func (s *Service) markSent(ctx context.Context, b []byte) []byte {
	sent, err := s.Handoffs(ctx)
	if err != nil || len(sent) == 0 {
		return b
	}
	var v map[string]any
	if json.Unmarshal(b, &v) != nil {
		return b
	}
	if groups, ok := v["groups"].([]any); ok {
		for _, g := range groups {
			gm, _ := g.(map[string]any)
			items, _ := gm["items"].([]any)
			for _, it := range items {
				im, _ := it.(map[string]any)
				if _, ok := sent[im["idea_id"].(string)]; ok {
					im["sent_to_studio"] = true
				}
			}
		}
	}
	// Today's Next to make rows carry the same state (W10-12).
	if rows, ok := v["next_to_make"].([]any); ok {
		for _, r := range rows {
			rm, _ := r.(map[string]any)
			id, _ := rm["idea_id"].(string)
			if sid, ok := sent[id]; ok {
				if st, _ := rm["studio"].(map[string]any); st == nil || st["state"] != "studio_off" {
					rm["studio"] = map[string]any{"state": "sent", "studio_idea_id": sid, "text": "Sent to Studio"}
				}
			}
		}
	}
	if sel, ok := v["selected"].(map[string]any); ok {
		if sid, ok := sent[sel["idea_id"].(string)]; ok {
			sel["studio"] = map[string]any{"state": "sent", "studio_idea_id": sid, "text": "Sent to Studio"}
		}
	}
	nb, err := json.Marshal(v)
	if err != nil {
		return b
	}
	return nb
}

func (h *handlers) sheet(c *gin.Context) {
	kind, id := c.Param("kind"), c.Param("id")
	if !sheets[kind] {
		platform.Fail(c, platform.NotFound())
		return
	}
	if sample(c) {
		b, err := Sample("sheet", kind, id)
		if err != nil {
			platform.Fail(c, err)
			return
		}
		raw(c, 200, b)
		return
	}
	if !(kind == "test" && id == "new") {
		if _, err := uuid.Parse(id); err != nil {
			platform.Fail(c, platform.NotFound())
			return
		}
	}
	b, err := h.s.Raw(ctxOf(c), "/internal/v1/sheets/"+kind+"/"+id, passQuery(c, "ver"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	if kind == "idea" {
		b = h.s.markSentIdea(ctxOf(c), b)
	}
	raw(c, 200, b)
}

func (s *Service) markSentIdea(ctx context.Context, b []byte) []byte {
	var v map[string]any
	if json.Unmarshal(b, &v) != nil {
		return b
	}
	sel, _ := v["idea"].(map[string]any)
	if sel == nil {
		return b
	}
	sent, _ := s.Handoffs(ctx)
	if sid, ok := sent[sel["idea_id"].(string)]; ok {
		sel["studio"] = map[string]any{"state": "sent", "studio_idea_id": sid, "text": "Sent to Studio"}
		if nb, err := json.Marshal(v); err == nil {
			return nb
		}
	}
	return b
}

func (h *handlers) ask(c *gin.Context) {
	q := strings.TrimSpace(c.Query("q"))
	if n := len([]rune(q)); n < 3 || n > 300 {
		platform.Fail(c, platform.BadRequest("invalid_q", "Ask with 3 to 300 characters."))
		return
	}
	if sample(c) {
		b, err := Sample("ask", "", "")
		if err != nil {
			platform.Fail(c, err)
			return
		}
		raw(c, 200, b)
		return
	}
	b, err := h.s.Raw(ctxOf(c), "/internal/v1/ask", url.Values{"q": {q}})
	if err != nil {
		platform.Fail(c, err)
		return
	}
	raw(c, 200, b)
}

func (h *handlers) setup(c *gin.Context) {
	ctx := ctxOf(c)
	var view json.RawMessage
	var err error
	if sample(c) {
		view, err = Sample("setup", "", "")
	} else {
		view, err = h.s.Raw(ctx, "/internal/v1/setup", nil)
	}
	if err != nil {
		platform.Fail(c, err)
		return
	}
	spendV, err := h.s.Lines(ctx)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	caps, _ := h.s.Capabilities(ctx)
	c.JSON(200, gin.H{"view": view, "spend": spendV, "capabilities": caps, "setup": gin.H{"apify": "/connections#apify", "contentlab": "/connections#contentlab"}})
}

func (h *handlers) sources(c *gin.Context) {
	if sample(c) {
		c.JSON(200, gin.H{"items": []any{}, "next_cursor": nil})
		return
	}
	b, err := h.s.Raw(ctxOf(c), "/internal/v1/sources", passQuery(c, "kind", "platform", "limit", "cursor"))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	raw(c, 200, b)
}

func (h *handlers) sourceEvent(change string) func(ctx context.Context, b []byte) {
	return func(ctx context.Context, b []byte) {
		var v struct {
			ID     string `json:"id"`
			Handle string `json:"handle"`
		}
		_ = json.Unmarshal(b, &v)
		h.s.emitNow(ctx, "source.changed", "source", v.ID, "Source "+change+": "+v.Handle, map[string]any{"source_id": v.ID, "change": change})
	}
}

func (h *handlers) addSource(c *gin.Context) {
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/sources", nil, b, h.sourceEvent("added"))
}

func (h *handlers) bulk(c *gin.Context) {
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/sources/bulk", nil, b, nil)
}

func (h *handlers) patchSource(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPatch, "/internal/v1/sources/"+id.String(), nil, b, h.sourceEvent("changed"))
}

func (h *handlers) removeSource(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	keep := c.DefaultQuery("keep_posts", "true") != "false"
	if !keep && c.Query("confirm") != "true" {
		n, err := h.s.sourcePosts(ctxOf(c), id)
		if err != nil {
			platform.Fail(c, err)
			return
		}
		platform.Fail(c, platform.ConfirmRequired("Deletes "+strconv.Itoa(n)+" posts and their measures."))
		return
	}
	h.forward(c, http.MethodDelete, "/internal/v1/sources/"+id.String(), url.Values{"keep_posts": {strconv.FormatBool(keep)}}, nil, h.sourceEvent("removed"))
}

// sourcePosts counts a source's posts (the loss sentence for a delete).
func (s *Service) sourcePosts(ctx context.Context, id uuid.UUID) (int, error) {
	var list struct {
		Items []struct {
			ID    string `json:"id"`
			Posts int    `json:"posts"`
		} `json:"items"`
	}
	if err := s.json(ctx, http.MethodGet, "/internal/v1/sources", url.Values{"limit": {"200"}}, nil, &list); err != nil {
		return 0, err
	}
	for _, x := range list.Items {
		if x.ID == id.String() {
			return x.Posts, nil
		}
	}
	return 0, platform.NotFound()
}

func (h *handlers) plan(c *gin.Context) {
	b, ok := bind[RunBody](c)
	if !ok {
		return
	}
	v, err := h.s.Plan(ctxOf(c), b)
	out(c, 200, v, err)
}

func (h *handlers) start(c *gin.Context) {
	b, ok := bind[RunBody](c)
	if !ok {
		return
	}
	r, err := h.s.StartRun(ctxOf(c), b, c.GetHeader(platform.IdempotencyHeader), false)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.JSON(http.StatusAccepted, RunStarted{RunID: r.ID, State: r.State})
}

func (h *handlers) runs(c *gin.Context) {
	limit, _ := strconv.Atoi(c.DefaultQuery("limit", "50"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	v, err := h.s.Runs(ctxOf(c), c.Query("state"), limit)
	if v == nil {
		v = []Run{}
	}
	out(c, 200, gin.H{"items": v, "next_cursor": nil}, err)
}

func (h *handlers) run(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	v, err := h.s.Progress(ctxOf(c), id)
	out(c, 200, v, err)
}

func (h *handlers) stop(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	st, err := h.s.Stop(ctxOf(c), id)
	out(c, 200, gin.H{"state": st}, err)
}

// stream polls the run and writes §5.3 events; Last-Event-ID resumes.
func (h *handlers) stream(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	ctx := ctxOf(c)
	if _, err := h.s.Progress(ctx, id); err != nil {
		platform.Fail(c, err)
		return
	}
	seen := map[string]bool{}
	if last := platform.LastEventID(c); strings.HasPrefix(last, id.String()+":") {
		key := strings.TrimPrefix(last, id.String()+":")
		for _, k := range []string{"1-queued", "2-started"} {
			if k <= key {
				seen[k] = true
			}
		}
		seen[key] = true
	}
	c.Header("Content-Type", "text/event-stream")
	c.Header("Cache-Control", "no-cache")
	c.Header("X-Accel-Buffering", "no")
	c.Status(http.StatusOK)
	every := h.s.streamEvery
	if every <= 0 {
		every = 4 * time.Second
	}
	for {
		evs, done, err := h.s.StreamStep(ctx, id, seen)
		if err != nil {
			return
		}
		for _, e := range evs {
			b, _ := json.Marshal(e.Data)
			_, _ = c.Writer.WriteString("id: " + e.ID + "\nevent: " + e.Type + "\ndata: " + string(b) + "\n\n")
		}
		c.Writer.Flush()
		if done {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(every):
		}
	}
}

func (h *handlers) exo(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/posts/"+id.String()+"/exogenous", nil, b, nil)
}

func (h *handlers) unexo(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	h.forward(c, http.MethodDelete, "/internal/v1/posts/"+id.String()+"/exogenous", nil, nil, nil)
}

func (h *handlers) ideas(c *gin.Context) {
	b, ok := bind[IdeaBody](c)
	if !ok {
		return
	}
	v, st, err := h.s.Ideas(ctxOf(c), b)
	out(c, st, v, err)
}

func (h *handlers) ideaState(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/ideas/"+id.String()+"/state", nil, b, nil)
}

func (h *handlers) sendToStudio(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	v, st, err := h.s.SendToStudio(ctxOf(c), id)
	out(c, st, v, err)
}

type scriptBody struct {
	IdeaID    string `json:"idea_id"`
	Platform  string `json:"platform"`
	DurationS int    `json:"duration_s"`
	Confirm   bool   `json:"confirm"`
}

func (h *handlers) writeScript(c *gin.Context) {
	b, ok := bind[scriptBody](c)
	if !ok {
		return
	}
	if _, err := uuid.Parse(b.IdeaID); err != nil {
		platform.Fail(c, platform.BadRequest("invalid_idea", "idea_id must be an idea's id."))
		return
	}
	v, err := h.s.WriteScript(ctxOf(c), b.IdeaID, b.Platform, b.DurationS, b.Confirm)
	out(c, http.StatusAccepted, v, err)
}

func (h *handlers) patchScript(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPatch, "/internal/v1/scripts/"+id.String(), nil, b, func(ctx context.Context, rb []byte) {
		var v struct {
			Version int `json:"version"`
		}
		_ = json.Unmarshal(rb, &v)
		h.s.emitNow(ctx, "script.saved", "script", id.String(), "A script was saved.", map[string]any{"script_id": id, "version": v.Version})
	})
}

func (h *handlers) restore(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/scripts/"+id.String()+"/restore", nil, b, nil)
}

type judgeBody struct {
	Variants []string `json:"variants"`
	Confirm  bool     `json:"confirm"`
}

func (h *handlers) judge(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[judgeBody](c)
	if !ok {
		return
	}
	v, err := h.s.Judge(ctxOf(c), id.String(), b.Variants, b.Confirm)
	out(c, http.StatusAccepted, v, err)
}

func (h *handlers) predict(c *gin.Context) {
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/predictions", nil, b, func(ctx context.Context, rb []byte) {
		var v struct {
			ID        string `json:"prediction_id"`
			Predictor string `json:"predictor"`
		}
		_ = json.Unmarshal(rb, &v)
		h.s.emitNow(ctx, "prediction.frozen", "prediction", v.ID, "A prediction was frozen.", map[string]any{"prediction_id": v.ID, "predictor": v.Predictor})
	})
}

func (h *handlers) void(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	if r, _ := b["reason"].(string); strings.TrimSpace(r) == "" {
		platform.Fail(c, platform.BadRequest("reason_required", "A reason is required to void a prediction."))
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/predictions/"+id.String()+"/void", nil, b, nil)
}

func (h *handlers) test(c *gin.Context) {
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/tests", nil, b, nil)
}

func (h *handlers) patchTest(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPatch, "/internal/v1/tests/"+id.String(), nil, b, nil)
}

func (h *handlers) event(c *gin.Context) {
	id, ok := pathUUID(c, "id")
	if !ok {
		return
	}
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	h.forward(c, http.MethodPost, "/internal/v1/radar/events/"+id.String(), nil, b, nil)
}

func (h *handlers) spend(c *gin.Context) {
	v, err := h.s.Lines(ctxOf(c))
	out(c, 200, v, err)
}

func (h *handlers) putLine(c *gin.Context) {
	b, ok := bind[LinePatch](c)
	if !ok {
		return
	}
	v, err := h.s.PutLine(ctxOf(c), c.Param("line"), b)
	out(c, 200, v, err)
}

func (h *handlers) schedule(c *gin.Context) {
	b, err := h.s.Raw(ctxOf(c), "/internal/v1/schedule", nil)
	if err != nil {
		platform.Fail(c, err)
		return
	}
	raw(c, 200, b)
}

func (h *handlers) putSchedule(c *gin.Context) {
	b, ok := bind[map[string]any](c)
	if !ok {
		return
	}
	job := c.Param("job")
	if !regexpJob.MatchString(job) {
		platform.Fail(c, platform.NotFound())
		return
	}
	h.forward(c, http.MethodPut, "/internal/v1/schedule/"+job, nil, b, nil)
}
