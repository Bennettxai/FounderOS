package brain_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/brain"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
)

type ingestBody struct {
	ID           uuid.UUID `json:"id"`
	Kind         string    `json:"kind"`
	Title        string    `json:"title"`
	SourceURL    *string   `json:"source_url"`
	Filename     *string   `json:"filename"`
	Status       string    `json:"status"`
	OESignalID   *string   `json:"oe_signal_id"`
	ErrorCode    *string   `json:"error_code"`
	ErrorMessage *string   `json:"error_message"`
	CreatedBy    *string   `json:"created_by"`
}

func (e *env) ingestRow(id uuid.UUID) ingestBody {
	e.t.Helper()
	var b ingestBody
	if err := e.pool.QueryRow(context.Background(), `SELECT id, kind, title, status, oe_signal_id, error_code, error_message, created_by, filename, source_url
		FROM fos_brain_ingests WHERE id = $1`, id).Scan(&b.ID, &b.Kind, &b.Title, &b.Status, &b.OESignalID, &b.ErrorCode, &b.ErrorMessage, &b.CreatedBy, &b.Filename, &b.SourceURL); err != nil {
		e.t.Fatal(err)
	}
	return b
}

// M07-B08: text goes to /api/ingest and the row says indexed with OE's
// signal id; the activity log and the brain topic carry it.
func TestIngestTextIndexed(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("text")
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Refund policy", "text": "Refunds within 30 days.", "node": "policies"})
	want(t, r, http.StatusCreated)
	var b ingestBody
	r.json(t, &b)
	if b.Kind != "text" || b.Status != "indexed" || b.OESignalID == nil || *b.OESignalID == "" || b.CreatedBy == nil || *b.CreatedBy != tn.member.ID {
		t.Fatalf("ingest %+v", b)
	}
	if n := e.count(`SELECT count(*) FROM fos_activity WHERE workspace_id = $1 AND topic = 'brain' AND type IN ('brain.ingest_started', 'brain.ingest_indexed')`, tn.ws); n != 2 {
		t.Fatalf("activity rows %d, want started and indexed", n)
	}
	// It's searchable straight away, in its node.
	_, sb := e.search(tn, "refunds within", "")
	if len(sb.Results) != 1 || !strings.Contains(sb.Results[0].URI, "/policies/") {
		t.Fatalf("search after ingest %+v", sb)
	}
	// The list shows it.
	r = e.do(http.MethodGet, api+"/brain/ingests", &tn.member, tn.ws, nil)
	want(t, r, http.StatusOK)
	var list struct {
		Items      []ingestBody `json:"items"`
		NextCursor *string      `json:"next_cursor"`
	}
	r.json(t, &list)
	if len(list.Items) != 1 || list.Items[0].ID != b.ID {
		t.Fatalf("list %+v", list)
	}
	// Validation.
	wantErr(t, e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "", "text": "x"}), 400, "invalid_title")
	wantErr(t, e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "x", "text": "  "}), 400, "text_required")
	wantErr(t, e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "x", "text": strings.Repeat("a", brain.TextMaxBytes+1)}), 413, "too_large")
	// No brain: 503 with the Set up link, and nothing recorded.
	e2 := newEnv(t, noOE)
	tn2 := e2.tenant("text-none")
	r = e2.do(http.MethodPost, api+"/brain/ingest/text", &tn2.member, tn2.ws, map[string]any{"title": "x", "text": "y"})
	wantErr(t, r, http.StatusServiceUnavailable, "not_configured")
	if n := e2.count(`SELECT count(*) FROM fos_brain_ingests WHERE workspace_id = $1`, tn2.ws); n != 0 {
		t.Fatal("a refused ingest was recorded")
	}
}

// assetLog records what the fake engine's /api/assets got.
type assetLog struct{ bodies []map[string]any }

// watchAssets wraps the fake: every /api/assets body is kept.
func (e *env) watchAssets() *assetLog {
	l := &assetLog{}
	e.fake.SetObserver(func(r *http.Request, body []byte) {
		if r.URL.Path == "/api/assets" {
			var m map[string]any
			_ = json.Unmarshal(body, &m)
			l.bodies = append(l.bodies, m)
		}
	})
	return l
}

// M07-B08: a PDF goes to /api/assets as base64 (never a server path), and
// the original is kept in storage.
func TestUploadPdfGoesToAssetsBase64(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("pdf")
	log := e.watchAssets()
	pdf := []byte("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer\n%%EOF\n")
	r := e.upload(tn, &tn.member, part{"Q3 board deck.pdf", pdf})
	want(t, r, http.StatusCreated)
	var b struct {
		Items []ingestBody `json:"items"`
	}
	r.json(t, &b)
	if len(b.Items) != 1 || b.Items[0].Kind != "file" || b.Items[0].Status != "sending" || b.Items[0].Title != "Q3 board deck" {
		t.Fatalf("items %+v", b.Items)
	}
	id := b.Items[0].ID
	e.waitFor("the pdf to be indexed", func() bool { return e.ingestRow(id).Status == "indexed" })
	if len(log.bodies) != 1 {
		t.Fatalf("%d asset calls", len(log.bodies))
	}
	body := log.bodies[0]
	raw, err := base64.StdEncoding.DecodeString(fmt.Sprint(body["content_base64"]))
	if err != nil || !bytes.Equal(raw, pdf) || body["filename"] != "Q3 board deck.pdf" {
		t.Fatalf("asset body %v", body)
	}
	for k := range body {
		if k == "path" || k == "file_path" {
			t.Fatalf("asset call sent a server path: %v", body)
		}
	}
	// The original is in storage under <ws>/brain/<ingest id>/<name>.
	p := filepath.Join(e.d.Config.StorageDir, tn.ws.String(), "brain", id.String(), "Q3 board deck.pdf")
	if got, err := os.ReadFile(p); err != nil || !bytes.Equal(got, pdf) {
		t.Fatalf("stored original %v", err)
	}
	if n := e.fake.Calls("/api/ingest"); n != 0 {
		t.Fatalf("a pdf went to /api/ingest (%d calls)", n)
	}
}

// M07-B08: markdown goes to /api/ingest as text.
func TestUploadMdGoesToIngest(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("md")
	log := e.watchAssets()
	r := e.upload(tn, &tn.member, part{"playbook.md", []byte("# Playbook\n\nCall every lead within an hour.")}, part{"notes.txt", []byte("Plain text notes about churn.")})
	want(t, r, http.StatusCreated)
	var b struct {
		Items []ingestBody `json:"items"`
	}
	r.json(t, &b)
	if len(b.Items) != 2 {
		t.Fatalf("items %+v", b.Items)
	}
	for _, it := range b.Items {
		id := it.ID
		e.waitFor("indexed", func() bool { return e.ingestRow(id).Status == "indexed" })
	}
	if len(log.bodies) != 0 || e.fake.Calls("/api/ingest") != 2 {
		t.Fatalf("asset calls %d, ingest calls %d", len(log.bodies), e.fake.Calls("/api/ingest"))
	}
	_, sb := e.search(tn, "within an hour", "")
	if len(sb.Results) != 1 || sb.Results[0].Title != "playbook" {
		t.Fatalf("search %+v", sb)
	}
}

// M07-B08: over 20 MB is 413, an unknown type 415, more than 10 files 400;
// nothing is stored or sent when a request is refused.
func TestUpload413And415(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("limits")
	e.s.SetConfig(brain.Config{UploadMaxBytes: 1 << 20, URLFetchMaxBytes: 5 << 20})
	r := e.upload(tn, &tn.member, part{"big.pdf", bytes.Repeat([]byte("x"), 1<<20+1)})
	wantErr(t, r, http.StatusRequestEntityTooLarge, "too_large")
	r = e.upload(tn, &tn.member, part{"tool.exe", []byte("MZ")})
	wantErr(t, r, http.StatusUnsupportedMediaType, "unsupported_media_type")
	r = e.upload(tn, &tn.member, part{"ok.md", []byte("fine")}, part{"bad.zip", []byte("PK")})
	wantErr(t, r, http.StatusUnsupportedMediaType, "unsupported_media_type")
	var many []part
	for i := 0; i < 11; i++ {
		many = append(many, part{fmt.Sprintf("n%d.md", i), []byte("x")})
	}
	wantErr(t, e.upload(tn, &tn.member, many...), http.StatusBadRequest, "too_many_files")
	if n := e.count(`SELECT count(*) FROM fos_brain_ingests WHERE workspace_id = $1`, tn.ws); n != 0 {
		t.Fatalf("%d rows written for refused uploads", n)
	}
	if e.fake.Calls("/api/ingest")+e.fake.Calls("/api/assets") != 0 {
		t.Fatal("a refused upload reached OE")
	}
	// The default cap is 20 MB.
	if c := brain.ConfigFrom(func(string) string { return "" }); c.UploadMaxBytes != 20<<20 || c.URLFetchMaxBytes != 5<<20 {
		t.Fatalf("defaults %+v", c)
	}
	if c := brain.ConfigFrom(func(k string) string {
		return map[string]string{"FOS_BRAIN_UPLOAD_MAX_MB": "7", "FOS_BRAIN_URL_FETCH_MAX_MB": "2"}[k]
	}); c.UploadMaxBytes != 7<<20 || c.URLFetchMaxBytes != 2<<20 {
		t.Fatalf("env %+v", c)
	}
}

// M07-B08: a failed ingest keeps OE's real error, and Retry sends it again.
func TestIngestFailedKeepsRealError(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("fail")
	_ = e.oeWS(tn)
	e.fake.FailRoute("/api/ingest", 500)
	r := e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Doomed", "text": "This will fail."})
	wantErr(t, r, http.StatusBadGateway, "oe_failed")
	var eb struct {
		Error struct {
			Message string `json:"message"`
			Detail  struct {
				Ingest ingestBody `json:"ingest"`
			} `json:"detail"`
		} `json:"error"`
	}
	r.json(t, &eb)
	row := e.ingestRow(eb.Error.Detail.Ingest.ID)
	if row.Status != "failed" || row.ErrorMessage == nil || !strings.Contains(*row.ErrorMessage, "fake failure on /api/ingest") {
		t.Fatalf("row %+v (message %v)", row, row.ErrorMessage)
	}
	if !strings.Contains(eb.Error.Message, "fake failure on /api/ingest") {
		t.Fatalf("response message %q isn't OE's", eb.Error.Message)
	}
	// Another member can't retry someone else's ingest (§5.1); a manager can.
	other := fostest.NewUser(t, e.pool, "fail-other-member")
	fostest.AddMember(t, e.pool, tn.ws, other, "member")
	e.fake.FailRoute("/api/ingest", 0)
	wantErr(t, e.do(http.MethodPost, api+"/brain/ingests/"+row.ID.String()+"/retry", &other, tn.ws, nil), http.StatusForbidden, "role_required")
	r = e.do(http.MethodPost, api+"/brain/ingests/"+row.ID.String()+"/retry", &tn.manager, tn.ws, nil)
	want(t, r, http.StatusAccepted)
	var back ingestBody
	r.json(t, &back)
	if back.Status != "sending" {
		t.Fatalf("retry answered %s, want sending", back.Status)
	}
	e.waitFor("the retry to index", func() bool { return e.ingestRow(row.ID).Status == "indexed" })
	if r := e.ingestRow(row.ID); r.ErrorMessage != nil || r.OESignalID == nil {
		t.Fatalf("after retry %+v", r)
	}
	// Retrying an indexed ingest is a 409.
	wantErr(t, e.do(http.MethodPost, api+"/brain/ingests/"+row.ID.String()+"/retry", &tn.member, tn.ws, nil), http.StatusConflict, "not_failed")
	// OE down: the attempt is recorded as failed with the real error.
	e.fake.Set(fakes.ScenarioError)
	r = e.do(http.MethodPost, api+"/brain/ingest/text", &tn.member, tn.ws, map[string]any{"title": "Down", "text": "OE is down."})
	wantErr(t, r, http.StatusBadGateway, "oe_failed")
	if n := e.count(`SELECT count(*) FROM fos_brain_ingests WHERE workspace_id = $1 AND status = 'failed' AND error_message LIKE '%fake service error%'`, tn.ws); n != 1 {
		t.Fatalf("down ingest rows %d", n)
	}
}

// loopbackOnly lets the website guard reach the test's httptest server and
// nothing else private.
func loopbackOnly(ip net.IP) error {
	if ip.Equal(net.IPv4(127, 0, 0, 1)) {
		return nil
	}
	return fmt.Errorf("refused %s", ip)
}

// M07-B09 end to end: Go fetches the page through the guard, cleans it and
// ingests the text with the final URL as source_id; a private address is
// refused before anything is stored.
func TestURLIngestEndToEnd(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("url")
	article := strings.Repeat("The growth retainer includes weekly strategy calls and a monthly report. ", 8)
	page := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/old" {
			http.Redirect(w, r, "/pricing", http.StatusFound)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = io.WriteString(w, `<html><head><title>Pricing</title><meta property="og:title" content="Our pricing"></head><body>
			<nav>Home | About | Contact</nav><article><h1>Pricing</h1><p>`+article+`</p></article><script>track()</script></body></html>`)
	}))
	defer page.Close()
	e.s.FetchPolicy = loopbackOnly
	r := e.do(http.MethodPost, api+"/brain/ingest/url", &tn.member, tn.ws, map[string]any{"url": page.URL + "/old"})
	want(t, r, http.StatusCreated)
	var b ingestBody
	r.json(t, &b)
	if b.Kind != "url" || b.Status != "indexed" || b.Title != "Our pricing" || b.SourceURL == nil || *b.SourceURL != page.URL+"/pricing" {
		t.Fatalf("url ingest %+v", b)
	}
	_, sb := e.search(tn, "weekly strategy calls", "")
	if len(sb.Results) != 1 {
		t.Fatalf("search %+v", sb)
	}
	// Production policy: loopback is refused.
	e.s.FetchPolicy = nil
	r = e.do(http.MethodPost, api+"/brain/ingest/url", &tn.member, tn.ws, map[string]any{"url": page.URL + "/pricing"})
	wantErr(t, r, http.StatusBadRequest, "url_refused")
	r = e.do(http.MethodPost, api+"/brain/ingest/url", &tn.member, tn.ws, map[string]any{"url": "http://169.254.169.254/latest/meta-data/"})
	wantErr(t, r, http.StatusBadRequest, "url_refused")
	if n := e.count(`SELECT count(*) FROM fos_brain_ingests WHERE workspace_id = $1 AND kind = 'url'`, tn.ws); n != 1 {
		t.Fatalf("refused URLs were recorded (%d rows)", n)
	}
}
