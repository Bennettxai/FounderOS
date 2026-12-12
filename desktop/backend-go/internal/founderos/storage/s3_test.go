package storage

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/johannesboyne/gofakes3"
	"github.com/johannesboyne/gofakes3/backend/s3mem"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// fakeS3 is an in-process S3 server (gofakes3) speaking the real S3 HTTP
// protocol, so these tests drive minio's client over HTTP, multipart and
// Range included.
func fakeS3(t *testing.T) platform.Config {
	t.Helper()
	mem := s3mem.New()
	if err := mem.CreateBucket("fos-media"); err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(gofakes3.New(mem).Server())
	t.Cleanup(srv.Close)
	return platform.Config{Storage: "s3", S3Endpoint: srv.URL, S3Bucket: "fos-media", S3Key: "test-key", S3Secret: "test-secret"}
}

func TestS3NotConfiguredWithoutSettings(t *testing.T) {
	for _, cfg := range []platform.Config{
		{Storage: "s3"},
		{Storage: "s3", S3Endpoint: "http://127.0.0.1:9000", S3Bucket: "b", S3Key: "k"},
	} {
		if _, err := NewS3(cfg); !errors.Is(err, ErrNotConfigured) {
			t.Fatalf("missing settings: %v", err)
		}
	}
	if _, err := NewS3(platform.Config{S3Endpoint: "http://127.0.0.1:9000/bucket", S3Bucket: "b", S3Key: "k", S3Secret: "s"}); err == nil || strings.Contains(err.Error(), "s\"") {
		t.Fatalf("an endpoint with a path is refused without echoing the secret: %v", err)
	}
	if _, err := New(platform.Config{Storage: "s3"}, nil); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("New with FOS_STORAGE=s3 and no settings: %v", err)
	}
}

func TestS3PutGetStatDelete(t *testing.T) {
	b, err := NewS3(fakeS3(t))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	key, _ := Key(uuid.New(), "studio", "clip1", "clip.mp4")
	data := []byte("0123456789abcdefghij")
	obj, err := b.Put(ctx, key, bytes.NewReader(data), PutOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if obj.Size != 20 || obj.ContentType != "video/mp4" || obj.Key != key || time.Since(obj.ModTime) > time.Minute {
		t.Fatalf("put: %+v", obj)
	}
	rc, got, err := b.Get(ctx, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	all, _ := io.ReadAll(rc)
	rc.Close()
	if !bytes.Equal(all, data) || got.Size != 20 {
		t.Fatalf("full get %q %+v", all, got)
	}
	rc, _, err = b.Get(ctx, key, &Range{Start: 5, End: 9})
	if err != nil {
		t.Fatal(err)
	}
	part, _ := io.ReadAll(rc)
	rc.Close()
	if string(part) != "56789" {
		t.Fatalf("range %q", part)
	}
	for _, r := range []Range{{Start: 30, End: 40}, {Start: 5, End: 20}, {Start: 9, End: 5}} {
		if _, _, err := b.Get(ctx, key, &r); !errors.Is(err, ErrRangeNotSatisfy) {
			t.Fatalf("range %+v: %v", r, err)
		}
	}
	typed, _ := Key(uuid.New(), "lab", "x1", "notes.bin")
	if o, err := b.Put(ctx, typed, strings.NewReader("x"), PutOptions{ContentType: "text/plain"}); err != nil || o.ContentType != "text/plain" {
		t.Fatalf("stored content type: %+v %v", o, err)
	}
	if err := b.Delete(ctx, key); err != nil {
		t.Fatal(err)
	}
	if _, err := b.Stat(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("stat after delete: %v", err)
	}
	if _, _, err := b.Get(ctx, key, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("get after delete: %v", err)
	}
	if err := b.Delete(ctx, key); err != nil {
		t.Fatalf("deleting a missing key: %v", err)
	}
	for _, bad := range []string{"../etc/passwd", "not-a-uuid/studio/x/y", uuid.NewString() + "/studio/x/../../y"} {
		if _, err := b.Put(ctx, bad, strings.NewReader("x"), PutOptions{}); !errors.Is(err, ErrBadKey) {
			t.Fatalf("bad key %q: %v", bad, err)
		}
	}
}

func TestS3PutMultipartParts(t *testing.T) {
	b, err := NewS3(fakeS3(t))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	data := make([]byte, 12<<20+123) // 12 MB and a bit: 3 parts of 5 MB
	_, _ = rand.Read(data)
	key, _ := Key(uuid.New(), "studio", "big1", "footage.mov")
	// A part size under S3's 5 MB floor is raised to it.
	obj, err := b.PutMultipart(ctx, key, bytes.NewReader(data), PutOptions{PartSize: 1000})
	if err != nil {
		t.Fatal(err)
	}
	if obj.Parts != 3 || obj.Size != int64(len(data)) {
		t.Fatalf("parts %d size %d", obj.Parts, obj.Size)
	}
	edge := int64(5 << 20)
	rc, _, err := b.Get(ctx, key, &Range{Start: edge - 2, End: edge + 1})
	if err != nil {
		t.Fatal(err)
	}
	got, _ := io.ReadAll(rc)
	rc.Close()
	if !bytes.Equal(got, data[edge-2:edge+2]) {
		t.Fatal("range across a part boundary differs")
	}
	small, _ := Key(uuid.New(), "studio", "small1", "a.mov")
	if o, err := b.PutMultipart(ctx, small, strings.NewReader("tiny"), PutOptions{}); err != nil || o.Parts != 1 || o.Size != 4 {
		t.Fatalf("small multipart: %+v %v", o, err)
	}
}

// The media route streams an S3 object with Range, the same as local.
func TestS3MediaRange206(t *testing.T) {
	gin.SetMode(gin.TestMode)
	st, err := New(func() platform.Config {
		c := fakeS3(t)
		c.SecretKey = "test-secret"
		return c
	}(), nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := st.Backend().(*S3); !ok {
		t.Fatalf("FOS_STORAGE=s3 built %T", st.Backend())
	}
	d := platform.NewDeps(platform.ConfigFrom(func(string) string { return "" }), nil, nil, nil)
	Attach(d, st)
	e := gin.New()
	api := e.Group("/api/v1")
	d.Routes.Mount(api.Group("/fos"), api.Group("/fos-worker"), api.Group("/fos-hooks"), api.Group("/fos", platform.RefMiddleware()))
	Register(nil, d)

	key, _ := Key(uuid.New(), "studio", "clip1", "clip.mp4")
	if _, err := st.Put(context.Background(), key, strings.NewReader("0123456789abcdefghij"), PutOptions{}); err != nil {
		t.Fatal(err)
	}
	url, _, err := st.SignedURL(key, 0)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, url, nil)
	req.Header.Set("Range", "bytes=5-9")
	w := httptest.NewRecorder()
	e.ServeHTTP(w, req)
	if w.Code != http.StatusPartialContent || w.Body.String() != "56789" || w.Header().Get("Content-Range") != "bytes 5-9/20" || w.Header().Get("Content-Type") != "video/mp4" {
		t.Fatalf("range over s3: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
}
