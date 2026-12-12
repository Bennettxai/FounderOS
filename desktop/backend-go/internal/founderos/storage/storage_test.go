package storage

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type clock struct{ at time.Time }

func (c *clock) now() time.Time { return c.at }

type testEnv struct {
	st     *Store
	local  *Local
	drive  *FakeDrive
	clk    *clock
	engine *gin.Engine
	ws     uuid.UUID
}

func newTestEnv(t *testing.T) *testEnv {
	t.Helper()
	gin.SetMode(gin.TestMode)
	l, err := NewLocal(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	clk := &clock{at: time.Now()}
	drive := NewFakeDrive()
	st := NewStore(Options{Backend: l, Drive: drive, SecretKey: "test-secret", Now: clk.now})
	d := platform.NewDeps(platform.ConfigFrom(func(string) string { return "" }), nil, nil, nil)
	Attach(d, st)
	e := gin.New()
	api := e.Group("/api/v1")
	signed := api.Group("/fos", platform.RefMiddleware())
	d.Routes.Mount(api.Group("/fos"), api.Group("/fos-worker"), api.Group("/fos-hooks"), signed)
	Register(nil, d)
	return &testEnv{st: st, local: l, drive: drive, clk: clk, engine: e, ws: uuid.New()}
}

func (e *testEnv) get(t *testing.T, path string, hdr map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	e.engine.ServeHTTP(w, req)
	return w
}

func (e *testEnv) put(t *testing.T, name string, data []byte) string {
	t.Helper()
	key, err := Key(e.ws, "studio", "clip1", name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.Put(context.Background(), key, bytes.NewReader(data), PutOptions{}); err != nil {
		t.Fatal(err)
	}
	return key
}

func TestMediaRange206(t *testing.T) {
	e := newTestEnv(t)
	data := []byte("0123456789abcdefghij")
	key := e.put(t, "clip.mp4", data)
	url, exp, err := e.st.SignedURL(key, 0)
	if err != nil {
		t.Fatal(err)
	}
	if d := exp.Sub(e.clk.at); d > MaxSignedTTL || d < MaxSignedTTL-time.Second {
		t.Fatalf("default ttl %s, want 15 min", d)
	}

	w := e.get(t, url, map[string]string{"Range": "bytes=5-9"})
	if w.Code != http.StatusPartialContent || w.Body.String() != "56789" ||
		w.Header().Get("Content-Range") != "bytes 5-9/20" || w.Header().Get("Content-Length") != "5" ||
		w.Header().Get("Accept-Ranges") != "bytes" || w.Header().Get("Content-Type") != "video/mp4" {
		t.Fatalf("range: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
	if w := e.get(t, url, map[string]string{"Range": "bytes=-3"}); w.Code != 206 || w.Body.String() != "hij" {
		t.Fatalf("suffix range: %d %q", w.Code, w.Body.String())
	}
	if w := e.get(t, url, map[string]string{"Range": "bytes=15-"}); w.Code != 206 || w.Body.String() != "fghij" {
		t.Fatalf("open range: %d %q", w.Code, w.Body.String())
	}
	if w := e.get(t, url, map[string]string{"Range": "bytes=30-40"}); w.Code != http.StatusRequestedRangeNotSatisfiable ||
		w.Header().Get("Content-Range") != "bytes */20" {
		t.Fatalf("unsatisfiable: %d %v", w.Code, w.Header())
	}
	if w := e.get(t, url, nil); w.Code != 200 || w.Body.String() != string(data) {
		t.Fatalf("full: %d", w.Code)
	}
	req := httptest.NewRequest(http.MethodHead, url, nil)
	hw := httptest.NewRecorder()
	e.engine.ServeHTTP(hw, req)
	if hw.Code != 200 || hw.Body.Len() != 0 || hw.Header().Get("Content-Length") != "20" {
		t.Fatalf("head: %d len=%d", hw.Code, hw.Body.Len())
	}
}

func TestMediaExpired403(t *testing.T) {
	e := newTestEnv(t)
	key := e.put(t, "clip.mp4", []byte("data"))
	url, _, err := e.st.SignedURL(key, 15*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if w := e.get(t, url, nil); w.Code != 200 {
		t.Fatalf("fresh link: %d", w.Code)
	}
	e.clk.at = e.clk.at.Add(15*time.Minute + time.Second)
	w := e.get(t, url, nil)
	if w.Code != http.StatusForbidden || !strings.Contains(w.Body.String(), `"media_link_expired"`) {
		t.Fatalf("expired: %d %s", w.Code, w.Body.String())
	}
	// A tampered signature is 403 too, and says invalid, not expired.
	e.clk.at = time.Now()
	fresh, _, _ := e.st.SignedURL(key, 0)
	bad := fresh[:len(fresh)-2] + "xx"
	if w := e.get(t, bad, nil); w.Code != 403 || !strings.Contains(w.Body.String(), `"media_link_invalid"`) {
		t.Fatalf("tampered: %d %s", w.Code, w.Body.String())
	}
	// A different secret can't mint links for this store.
	other := NewStore(Options{Backend: e.local, SecretKey: "other", Now: e.clk.now})
	forged, _, _ := other.SignedURL(key, 0)
	if w := e.get(t, forged, nil); w.Code != 403 {
		t.Fatalf("forged: %d", w.Code)
	}
}

func TestTraversalRefused(t *testing.T) {
	e := newTestEnv(t)
	// A file outside the storage root that traversal would reach.
	outside := filepath.Join(filepath.Dir(e.local.Root()), "secret.txt")
	if err := os.WriteFile(outside, []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	ws := e.ws.String()
	bad := []string{
		"../secret.txt",
		ws + "/studio/../../secret.txt",
		ws + "/studio/clip1/../../../secret.txt",
		"/" + ws + "/studio/clip1/a.mp4",
		ws + "/studio/clip1/..",
		ws + "/studio/clip1/.hidden",
		ws + "/studio/clip1/a\\..\\b",
		ws + "/studio/clip1/a\x00b",
		ws + "/studio//a.mp4",
		ws + "/studio/clip1/sub/a.mp4",
		"not-a-uuid/studio/clip1/a.mp4",
	}
	ctx := context.Background()
	for _, k := range bad {
		if _, err := e.st.Put(ctx, k, strings.NewReader("x"), PutOptions{}); !errors.Is(err, ErrBadKey) {
			t.Errorf("Put(%q) = %v, want ErrBadKey", k, err)
		}
		if _, _, err := e.st.Get(ctx, k, nil); !errors.Is(err, ErrBadKey) {
			t.Errorf("Get(%q) = %v, want ErrBadKey", k, err)
		}
		if _, _, err := e.st.SignedURL(k, 0); !errors.Is(err, ErrBadKey) {
			t.Errorf("SignedURL(%q) = %v, want ErrBadKey", k, err)
		}
	}
	// Even a correctly signed token carrying a traversal key is refused.
	exp := e.clk.at.Add(time.Minute).Unix()
	k := e.st.keys[0]
	body := "v2." + k.id + "." + base64.RawURLEncoding.EncodeToString([]byte(ws+"/studio/../../secret.txt")) + "." + strconv.FormatInt(exp, 10)
	tok := body + "." + mac(k.key, body)
	if w := e.get(t, "/api/v1/fos/media/"+tok, nil); w.Code != 403 || strings.Contains(w.Body.String(), "secret") {
		t.Fatalf("signed traversal: %d %s", w.Code, w.Body.String())
	}
	// Path-level tricks never reach a file.
	for _, p := range []string{"/api/v1/fos/media/..%2F..%2Fsecret.txt", "/api/v1/fos/media/%2e%2e"} {
		if w := e.get(t, p, nil); w.Code == 200 || strings.Contains(w.Body.String(), "secret") {
			t.Fatalf("%s: %d %s", p, w.Code, w.Body.String())
		}
	}
}

func TestPutMultipartChunks(t *testing.T) {
	e := newTestEnv(t)
	data := make([]byte, 10_000+123)
	_, _ = rand.Read(data)
	key, _ := Key(e.ws, "studio", "big1", "footage.mov")
	obj, err := e.st.PutMultipart(context.Background(), key, bytes.NewReader(data), PutOptions{PartSize: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if obj.Parts != 11 || obj.Size != int64(len(data)) {
		t.Fatalf("parts %d size %d", obj.Parts, obj.Size)
	}
	rc, _, err := e.st.Get(context.Background(), key, &Range{Start: 999, End: 1001})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if !bytes.Equal(got, data[999:1002]) {
		t.Fatal("range across a part boundary differs")
	}
	if MultipartPartSize != 50<<20 {
		t.Fatal("default part size must be 50 MB")
	}
	entries, _ := os.ReadDir(filepath.Join(e.local.Root(), ".fos-multipart"))
	if len(entries) != 0 {
		t.Fatalf("staging left behind: %d", len(entries))
	}
	if err := e.st.Delete(context.Background(), key); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.Stat(context.Background(), key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("after delete: %v", err)
	}
}

func TestDriveKeysAreReadOnlyAndScoped(t *testing.T) {
	e := newTestEnv(t)
	other := uuid.New()
	e.drive.AddFile(e.ws, "fileA", "raw.mp4", []byte("drive-bytes"))
	key, _ := Key(e.ws, DriveModule, "fileA", "raw.mp4")
	url, _, err := e.st.SignedURL(key, 0)
	if err != nil {
		t.Fatal(err)
	}
	if w := e.get(t, url, map[string]string{"Range": "bytes=0-4"}); w.Code != 206 || w.Body.String() != "drive" {
		t.Fatalf("drive range: %d %q", w.Code, w.Body.String())
	}
	if _, err := e.st.Put(context.Background(), key, strings.NewReader("x"), PutOptions{}); !errors.Is(err, ErrReadOnly) {
		t.Fatalf("drive put: %v", err)
	}
	foreign, _ := Key(other, DriveModule, "fileA", "raw.mp4")
	if _, err := e.st.Stat(context.Background(), foreign); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another workspace's drive key: %v", err)
	}
	// Without a Drive connection the resolver is honest: not configured.
	plain := NewStore(Options{Backend: e.local, SecretKey: "s"})
	if _, err := plain.Stat(context.Background(), key); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("no drive: %v", err)
	}
}

func TestNoSecretMeansNoLinks(t *testing.T) {
	l, _ := NewLocal(t.TempDir())
	st := NewStore(Options{Backend: l})
	key, _ := Key(uuid.New(), "studio", "a", "b.mp4")
	if _, _, err := st.SignedURL(key, 0); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("got %v", err)
	}
	cfg := platform.ConfigFrom(func(k string) string {
		if k == "FOS_STORAGE" {
			return "s3"
		}
		return ""
	})
	if _, err := New(cfg, nil); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("s3 without keys: %v", err)
	}
}
