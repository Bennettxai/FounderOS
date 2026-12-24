package studio

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type zernioCall struct {
	op, contentType, idem string
	length                int64
	auth                  bool
	body                  string
}

// zernioAPI answers each "METHOD /path" from answers (the last one repeats)
// and records the calls. UPLOAD in an answer becomes the server's address.
func zernioAPI(t *testing.T, answers map[string][]string) (httpZernio, *[]zernioCall) {
	t.Helper()
	calls := []zernioCall{}
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		op := r.Method + " " + r.URL.RequestURI()
		calls = append(calls, zernioCall{op: op, contentType: r.Header.Get("Content-Type"), idem: r.Header.Get("Idempotency-Key"), length: r.ContentLength, auth: r.Header.Get("Authorization") != "", body: string(b)})
		key := r.Method + " " + r.URL.Path
		list := answers[key]
		if len(list) == 0 {
			t.Errorf("unexpected call %s", op)
			w.WriteHeader(500)
			return
		}
		if len(list) > 1 {
			answers[key] = list[1:]
		}
		status, body, _ := strings.Cut(list[0], " ")
		switch status {
		case "401":
			w.WriteHeader(401)
		case "404":
			w.WriteHeader(404)
		case "422":
			w.WriteHeader(422)
		case "503":
			w.WriteHeader(503)
		}
		_, _ = w.Write([]byte(strings.ReplaceAll(body, "UPLOAD", srv.URL+"/bucket")))
	}))
	t.Cleanup(srv.Close)
	hc := platform.RedactingClient(&http.Client{Timeout: time.Second})
	return httpZernio{key: "zk", base: srv.URL, hc: hc, upload: hc}, &calls
}

func TestZernioAccountsPicksOnePerPlatform(t *testing.T) {
	z, calls := zernioAPI(t, map[string][]string{"GET /accounts": {
		`200 {"data":[{"id":"ig-new","platform":"instagram","username":"new","isEnabled":true,"createdAt":"2026-05-01T00:00:00Z"},
			{"id":"ig-off","platform":"instagram","username":"off","isEnabled":false,"createdAt":"2026-01-01T00:00:00Z"},
			{"id":"fb-login","platform":"facebook","displayName":"Old page","isEnabled":true,"needsReconnection":true,"createdAt":"2026-01-01T00:00:00Z"}],
			"pagination":{"nextCursor":"c 2","hasMore":true}}`,
		`200 {"data":[{"id":"ig-first","platform":"instagram","username":"first","displayName":"First","isEnabled":true,"createdAt":"2026-02-01T00:00:00Z"},
			{"id":"fb","platform":"facebook","username":null,"displayName":"Page","isEnabled":true,"createdAt":"2026-06-01T00:00:00Z"}],
			"pagination":{"nextCursor":null,"hasMore":false}}`,
	}})
	got, err := z.Accounts(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got["instagram"] != (ZernioAccount{ID: "ig-first", Name: "@first"}) || got["facebook"] != (ZernioAccount{ID: "fb", Name: "Page"}) {
		t.Fatalf("accounts %+v", got)
	}
	if len(*calls) != 2 || !strings.Contains((*calls)[0].op, "platform=instagram%2Cfacebook") || !strings.Contains((*calls)[1].op, "cursor=c+2") {
		t.Fatalf("calls %+v", *calls)
	}
}

func TestZernioUploadConfirmsTheFile(t *testing.T) {
	z, calls := zernioAPI(t, map[string][]string{
		"POST /media/uploads":              {`200 {"id":"up1","uploadUrl":"UPLOAD?sig=secret","url":"https://media/early"}`},
		"PUT /bucket":                      {`200 `},
		"POST /media/uploads/up1/complete": {`200 {"id":"up1","url":"https://media/v.mp4","status":"completed"}`},
	})
	got, err := z.Upload(context.Background(), ZernioFile{Name: "v.mp4", ContentType: "video/mp4", Size: 5, Body: io.MultiReader(strings.NewReader("vi"), strings.NewReader("deo"))})
	if err != nil || got != "https://media/v.mp4" {
		t.Fatalf("%q %v", got, err)
	}
	put := (*calls)[1]
	if put.contentType != "video/mp4" || put.length != 5 || put.body != "video" || put.auth {
		t.Fatalf("PUT %+v", put)
	}
	if (*calls)[0].body != `{"contentType":"video/mp4","filename":"v.mp4","size":5}` || (*calls)[0].idem == "" {
		t.Fatalf("upload %+v", (*calls)[0])
	}
}

func TestZernioUploadNeverQuotesThePresignedURL(t *testing.T) {
	z, _ := zernioAPI(t, map[string][]string{"POST /media/uploads": {`200 {"id":"up1","uploadUrl":"http://127.0.0.1:1/bucket?sig=secret"}`}})
	_, err := z.Upload(context.Background(), ZernioFile{Name: "v.mp4", ContentType: "video/mp4", Size: 1, Body: strings.NewReader("v")})
	if err == nil || strings.Contains(err.Error(), "secret") || zernioRefused(err) {
		t.Fatalf("err %v", err)
	}
}

func createInput(schedule string) ZernioPostInput {
	in := ZernioPostInput{Caption: "New reel", MediaURL: "https://media/v.mp4", Accounts: map[string]string{"instagram": "ig", "facebook": "fb"}, Platforms: []string{"instagram", "facebook"}, ScheduledFor: schedule}
	if schedule != "" {
		in.Timezone = "UTC"
	}
	return in
}

func TestZernioCreatePostNowAndPlanned(t *testing.T) {
	none := `200 {"data":[],"pagination":{"nextCursor":null,"hasMore":false}}`
	z, calls := zernioAPI(t, map[string][]string{"GET /posts": {none}, "POST /posts": {`202 {"id":"p1"}`}})
	bodies := []map[string]any{}
	keys := map[string]bool{}
	for _, when := range []string{"", "2026-12-24T18:30:00Z", ""} {
		id, err := z.CreatePost(context.Background(), "fos-post:e:v1", createInput(when))
		if err != nil || id != "p1" {
			t.Fatalf("%q %v", id, err)
		}
		last := (*calls)[len(*calls)-1]
		var b map[string]any
		if err := json.Unmarshal([]byte(last.body), &b); err != nil {
			t.Fatal(err)
		}
		if !strings.HasPrefix(last.idem, "fos-post:e:v1:") || len(last.idem) > 255 {
			t.Fatalf("key %q", last.idem)
		}
		bodies, keys[last.idem] = append(bodies, b), true
	}
	if len(keys) != 2 {
		t.Fatalf("one key per body, the same for the same body: %v", keys)
	}
	if bodies[0]["publishNow"] != true || bodies[0]["scheduledFor"] != nil || bodies[0]["timezone"] != nil || bodies[0]["externalId"] != "fos-post:e:v1" {
		t.Fatalf("now %v", bodies[0])
	}
	if bodies[1]["publishNow"] != nil || bodies[1]["scheduledFor"] != "2026-12-24T18:30:00Z" || bodies[1]["timezone"] != "UTC" {
		t.Fatalf("planned %v", bodies[1])
	}
	want := `{"content":"New reel","mediaItems":[{"type":"video","url":"https://media/v.mp4"}],"platforms":[{"platform":"instagram","accountId":"ig"},{"platform":"facebook","accountId":"fb"}],"externalId":"fos-post:e:v1","publishNow":true}`
	if got := (*calls)[1].body; got != want {
		t.Fatalf("body %s", got)
	}
}

func TestZernioCreatePostFindsTheOneAlreadyMade(t *testing.T) {
	z, calls := zernioAPI(t, map[string][]string{
		"GET /posts":  {`200 {"data":[{"id":"made","status":"failed"}]}`, `200 {"data":[]}`, `503 {}`},
		"POST /posts": {`202 {"id":"new"}`},
	})
	for _, want := range []string{"made", "new"} {
		if id, err := z.CreatePost(context.Background(), "k", createInput("")); err != nil || id != want {
			t.Fatalf("%q %v, want %s", id, err, want)
		}
	}
	before := len(*calls)
	if _, err := z.CreatePost(context.Background(), "k", createInput("")); err == nil || len(*calls) != before+1 {
		t.Fatalf("a post is never made without knowing: %v", err)
	}
}

func TestZernioGetPostReadsEachPlatform(t *testing.T) {
	z, _ := zernioAPI(t, map[string][]string{"GET /posts/p1": {
		`200 {"id":"p1","status":"partial","platforms":[{"platform":"instagram","status":"published","platformPostUrl":"https://instagram.com/p/1","error":null},
			{"platform":"facebook","status":"failed","platformPostUrl":null,"error":{"message":"No access.","category":"auth"}}]}`,
		`404 {"error":{"code":"post_not_found","message":"Post not found"}}`, `503 nope`,
	}})
	st, err := z.GetPost(context.Background(), "p1")
	if err != nil || st.urls()["instagram"] != "https://instagram.com/p/1" {
		t.Fatalf("%+v %v", st, err)
	}
	if up, done, err := st.settled([]string{"instagram"}); len(up) != 1 || !done || err != nil {
		t.Fatalf("only what was asked counts: %v %v %v", up, done, err)
	}
	if up, _, err := st.settled([]string{"instagram", "facebook"}); len(up) != 1 || err == nil || !strings.Contains(err.Error(), "facebook: No access. (already up on instagram)") {
		t.Fatalf("err %v", err)
	}
	if _, err := z.GetPost(context.Background(), "p1"); !zernioGone(err) || platform.AsError(err).Message != "Zernio failed: GET /posts/p1: 404 Post not found" {
		t.Fatalf("404 %v", err)
	}
	if _, err := z.GetPost(context.Background(), "p1"); err == nil || zernioGone(err) || zernioRefused(err) {
		t.Fatalf("503 %v", err)
	}
}

func TestZernioPostStateSettled(t *testing.T) {
	leg := func(s string) map[string]ZernioLeg { return map[string]ZernioLeg{"instagram": {Status: s}} }
	for _, c := range []struct {
		name     string
		st       ZernioPostState
		up, fail bool
	}{
		{"scheduled", ZernioPostState{Status: "scheduled", Legs: leg("pending")}, false, false},
		{"media still processing", ZernioPostState{Status: "publishing", Legs: leg("uploading")}, false, false},
		{"up without a link yet", ZernioPostState{Status: "published", Legs: leg("published")}, true, false},
		{"cancelled in Zernio", ZernioPostState{Status: "cancelled", Legs: leg("pending")}, false, true},
		{"slow upload on a post Zernio already gave up on", ZernioPostState{Status: "failed", Legs: leg("uploading")}, false, false},
		{"platform removed in Zernio", ZernioPostState{Status: "published", Legs: nil}, false, true},
		{"moved back to draft in Zernio", ZernioPostState{Status: "draft", Legs: leg("pending")}, false, true},
	} {
		if up, done, err := c.st.settled([]string{"instagram"}); (len(up) == 1) != c.up || (err != nil) != c.fail || done != (c.up || c.fail) {
			t.Errorf("%s: %v %v %v", c.name, up, done, err)
		}
	}
}

func TestZernioRefusals(t *testing.T) {
	z, _ := zernioAPI(t, map[string][]string{"GET /posts/p1": {
		`422 {"error":{"code":"duplicate_content","message":"Same post."}}`, `422 {"error":{"code":"idempotency_conflict","message":"Still in flight."}}`, `401 {"error":{"code":"unauthorized","message":"Bad key."}}`, `503 {}`,
	}})
	for _, c := range []struct {
		name            string
		refused, locked bool
	}{{"refused", true, false}, {"in flight", false, false}, {"key revoked", true, true}, {"down", false, false}} {
		_, err := z.GetPost(context.Background(), "p1")
		if zernioRefused(err) != c.refused || zernioLocked(err) != c.locked {
			t.Errorf("%s: refused %v, locked %v (%v)", c.name, zernioRefused(err), zernioLocked(err), err)
		}
	}
	if _, err := (notConfiguredZernio{}).GetPost(context.Background(), "p1"); !zernioLocked(err) {
		t.Errorf("disconnected: %v", err)
	}
	for msg, want := range map[string]bool{
		"Zernio failed: facebook: It may have been published anyway, so check your Page before retrying":                  true,
		"Zernio failed: instagram: check the Instagram account first, it may already be live":                             true,
		"Zernio failed: instagram: Probably published: Instagram answered with a server error":                            true,
		"Zernio failed: instagram: Instagram did not confirm whether this post was published":                             true,
		"Zernio failed: instagram: Instagram reports this container as published, but its media ID could not be verified": true,
		"Zernio failed: instagram: this container already has a publish attempt":                                          true,
		postGone(errors.New("404")).Error():           true,
		"Zernio failed: instagram: Too long.":         false,
		"Zernio failed: GET /posts/p1: 404 Not Found": false,
	} {
		if mayBeLiveRe.MatchString(msg) != want {
			t.Errorf("%q", msg)
		}
	}
}

func TestZernioRetryPost(t *testing.T) {
	z, calls := zernioAPI(t, map[string][]string{"POST /posts/p1/retries": {`202 {"id":"job_post_p1"}`, `422 {"error":{"message":"Reconnect the account."}}`}})
	if err := z.RetryPost(context.Background(), "p1"); err != nil || (*calls)[0].body != "{}" {
		t.Fatalf("%v %+v", err, *calls)
	}
	if err := z.RetryPost(context.Background(), "p1"); err == nil || !strings.Contains(err.Error(), "Reconnect the account.") {
		t.Fatalf("err %v", err)
	}
}
