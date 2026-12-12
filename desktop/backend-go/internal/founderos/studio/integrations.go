package studio

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// ---- Google Drive (M10's google_drive connection; the drive fake) ----

// DriveFile is one file in a Drive folder.
type DriveFile = fakes.DriveFile

// DriveSource lists Drive folders and writes the export (§6.12).
type DriveSource interface {
	Configured(ctx context.Context) bool
	List(ctx context.Context, ws uuid.UUID, folder string) ([]DriveFile, error)
	Upload(ctx context.Context, ws uuid.UUID, folder, name string, r io.Reader) (string, error)
}

// notConfiguredDrive waits on M10's Google connection: honest, never a
// fake file.
type notConfiguredDrive struct{}

func (notConfiguredDrive) Configured(context.Context) bool { return false }
func (notConfiguredDrive) List(context.Context, uuid.UUID, string) ([]DriveFile, error) {
	return nil, platform.NotConfigured("Google Drive", "/connections#google_drive")
}
func (notConfiguredDrive) Upload(context.Context, uuid.UUID, string, string, io.Reader) (string, error) {
	return "", platform.NotConfigured("Google Drive", "/connections#google_drive")
}

type fakeDrive struct{ *fakes.Drive }

func (fakeDrive) Configured(context.Context) bool { return true }

// newDrive picks the Drive source; with the drive fake on, Studio registers
// the fake as the storage drive: resolver too (§6.14), so Drive clips play
// with Range.
//
// Both are built: the real source (M10's connection, not configured until it
// lands) and the fake, which a demo workspace always gets. The storage drive:
// resolver plays the fake's files only for scopes that resolve to it.
func newDrive(d *platform.Deps) (real, fake DriveSource) {
	f := fakes.NewDrive()
	if st := storage.From(d); st != nil {
		storage.Attach(d, storage.NewStore(storage.OptionsFor(d.Config, storage.Options{Backend: st.Backend(), Drive: scopedDriveResolver{d: d, fake: f}, Now: d.Now})))
	}
	return notConfiguredDrive{}, fakeDrive{f}
}

// scopedDriveResolver serves Drive keys from the fake for scopes that resolve
// to it, and answers not configured for the rest (M10 has no reader yet).
type scopedDriveResolver struct {
	d    *platform.Deps
	fake *fakes.Drive
}

func (r scopedDriveResolver) Stat(ctx context.Context, ws uuid.UUID, fileID string) (storage.Object, error) {
	if !r.d.Clients.UseFake(ctx, "drive") {
		return storage.Object{}, storage.ErrNotConfigured
	}
	return r.fake.Stat(ctx, ws, fileID)
}

func (r scopedDriveResolver) Open(ctx context.Context, ws uuid.UUID, fileID string, rng *storage.Range) (io.ReadCloser, storage.Object, error) {
	if !r.d.Clients.UseFake(ctx, "drive") {
		return nil, storage.Object{}, storage.ErrNotConfigured
	}
	return r.fake.Open(ctx, ws, fileID, rng)
}

// FakeDrive returns the drive fake when FOS_FAKES names drive (tests), or nil.
func (s *Service) FakeDrive() *fakes.Drive {
	if !s.d.Clients.InstallFake("drive") {
		return nil
	}
	if f, ok := s.driveFake.(fakeDrive); ok {
		return f.Drive
	}
	return nil
}

// ---- Zernio (posting) ----

// Zernio is the posting client (studio/zernio.go in the spec).
type Zernio interface {
	State(ctx context.Context) string // live, key_saved, error, not_set_up
	Accounts(ctx context.Context) (map[string]ZernioAccount, error)
	Presign(ctx context.Context, filename, contentType string, size int64) (uploadURL, mediaURL string, err error)
	Put(ctx context.Context, url string, r io.Reader) error
	CreatePost(ctx context.Context, key string, p ZernioPostInput) (string, error)
	GetPost(ctx context.Context, id string) (ZernioPostState, error)
}

// ZernioPostInput is POST /posts.
type ZernioPostInput struct {
	Caption      string            `json:"content"`
	MediaURL     string            `json:"mediaUrl"`
	Accounts     map[string]string `json:"accounts"`
	Platforms    []string          `json:"platforms"`
	ScheduledFor string            `json:"scheduledFor,omitempty"`
	Timezone     string            `json:"timezone,omitempty"`
}

// ZernioPostState is GET /posts/:id.
type ZernioPostState struct {
	ID     string            `json:"id"`
	Status string            `json:"status"`
	URLs   map[string]string `json:"urls"`
}

type notConfiguredZernio struct{}

func (notConfiguredZernio) State(context.Context) string { return string(platform.StateNotSetUp) }
func (notConfiguredZernio) Accounts(context.Context) (map[string]ZernioAccount, error) {
	return nil, platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) Presign(context.Context, string, string, int64) (string, string, error) {
	return "", "", platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) Put(context.Context, string, io.Reader) error {
	return platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) CreatePost(context.Context, string, ZernioPostInput) (string, error) {
	return "", platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) GetPost(context.Context, string) (ZernioPostState, error) {
	return ZernioPostState{}, platform.NotConfigured("Zernio", "/connections#zernio")
}

type fakeZernio struct{ *fakes.ZernioFake }

func (fakeZernio) State(context.Context) string { return string(platform.StateKeySaved) }
func (z fakeZernio) Accounts(ctx context.Context) (map[string]ZernioAccount, error) {
	a, err := z.ListAccounts(ctx)
	out := map[string]ZernioAccount{}
	for k, v := range a {
		out[k] = ZernioAccount{ID: v.ID, Name: v.Name}
	}
	return out, err
}
func (z fakeZernio) CreatePost(ctx context.Context, key string, p ZernioPostInput) (string, error) {
	return z.ZernioFake.CreatePost(ctx, key, p.Platforms, p.ScheduledFor)
}
func (z fakeZernio) GetPost(ctx context.Context, id string) (ZernioPostState, error) {
	p, err := z.ZernioFake.GetPost(ctx, id)
	return ZernioPostState{ID: p.ID, Status: p.Status, URLs: p.URLs}, err
}

// httpZernio is the live client. Its endpoints come from GladOS's
// zernio-publisher (GET /accounts, POST /media/presign, presigned PUT,
// POST /posts with idempotency-key, GET /posts/:id); the base URL is
// UNVERIFIED (ZERNIO_API_URL overrides it).
type httpZernio struct {
	key, base string
	hc        *http.Client
}

// State is key_saved; the live answer is the registered health check
// (GET /accounts), which zernioLive reads.
func (z httpZernio) State(context.Context) string { return string(platform.StateKeySaved) }

func (z httpZernio) do(ctx context.Context, method, path string, body any, hdr map[string]string, out any) error {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(jsonOf(body))
	}
	req, err := http.NewRequestWithContext(ctx, method, z.base+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+z.key)
	req.Header.Set("Content-Type", "application/json")
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := z.hc.Do(req)
	if err != nil {
		return platform.UpstreamFailed("Zernio", err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		return platform.UpstreamFailed("Zernio", fmt.Errorf("%s %s: %d %s", method, path, res.StatusCode, clip(string(b), 300)))
	}
	if out != nil {
		return json.Unmarshal(b, out)
	}
	return nil
}

func (z httpZernio) Accounts(ctx context.Context) (map[string]ZernioAccount, error) {
	var raw struct {
		Accounts []struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Platform string `json:"platform"`
		} `json:"accounts"`
	}
	if err := z.do(ctx, http.MethodGet, "/accounts", nil, nil, &raw); err != nil {
		return nil, err
	}
	out := map[string]ZernioAccount{}
	for _, a := range raw.Accounts {
		out[strings.ToLower(a.Platform)] = ZernioAccount{ID: a.ID, Name: a.Name}
	}
	return out, nil
}

func (z httpZernio) Presign(ctx context.Context, filename, ct string, size int64) (string, string, error) {
	var out struct {
		UploadURL string `json:"uploadUrl"`
		PublicURL string `json:"publicUrl"`
	}
	err := z.do(ctx, http.MethodPost, "/media/presign", map[string]any{"filename": filename, "contentType": ct, "size": size}, nil, &out)
	return out.UploadURL, out.PublicURL, err
}

func (z httpZernio) Put(ctx context.Context, url string, r io.Reader) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, url, r)
	if err != nil {
		return err
	}
	res, err := z.hc.Do(req)
	if err != nil {
		return platform.UpstreamFailed("Zernio upload", err)
	}
	res.Body.Close()
	if res.StatusCode >= 300 {
		return platform.UpstreamFailed("Zernio upload", fmt.Errorf("PUT: %d", res.StatusCode))
	}
	return nil
}

func (z httpZernio) CreatePost(ctx context.Context, key string, p ZernioPostInput) (string, error) {
	var out struct {
		ID   string `json:"id"`
		Post struct {
			ID string `json:"_id"`
		} `json:"post"`
	}
	err := z.do(ctx, http.MethodPost, "/posts", p, map[string]string{"idempotency-key": key}, &out)
	return firstNonEmpty(out.ID, out.Post.ID), err
}

func (z httpZernio) GetPost(ctx context.Context, id string) (ZernioPostState, error) {
	var out ZernioPostState
	err := z.do(ctx, http.MethodGet, "/posts/"+id, nil, nil, &out)
	return out, err
}

func newZernio(_ *platform.Deps, e Env) (real, fake Zernio) {
	fake = fakeZernio{fakes.NewZernio()}
	if e.ZernioKey != "" {
		base := firstNonEmpty(os.Getenv("ZERNIO_API_URL"), "https://zernio.com/api/v1")
		return httpZernio{key: e.ZernioKey, base: strings.TrimRight(base, "/"), hc: platform.OutboundClient("zernio", 60*time.Second)}, fake
	}
	return notConfiguredZernio{}, fake
}

// FakeZernio returns the zernio fake when FOS_FAKES names zernio (tests), or nil.
func (s *Service) FakeZernio() *fakes.ZernioFake {
	if !s.d.Clients.InstallFake("zernio") {
		return nil
	}
	if z, ok := s.zernioFake.(fakeZernio); ok {
		return z.ZernioFake
	}
	return nil
}

// DemoZernio is the zernio fake a demo workspace posts through (W12).
func (s *Service) DemoZernio() *fakes.ZernioFake {
	z, _ := s.zernioFake.(fakeZernio)
	return z.ZernioFake
}

// ---- Apify (Find angles) ----

// Apify runs the Instagram search for Find angles.
type Apify interface {
	Configured() bool
	Live() bool
	SearchInstagram(ctx context.Context, q string) ([]string, error)
}

type fakeApify struct{}

func (fakeApify) Configured() bool { return true }
func (fakeApify) Live() bool       { return false }
func (fakeApify) SearchInstagram(_ context.Context, q string) ([]string, error) {
	return []string{"https://instagram.com/p/fake1 " + q, "https://instagram.com/p/fake2 " + q, "https://instagram.com/p/fake3 " + q}, nil
}

type noApify struct{}

func (noApify) Configured() bool { return false }
func (noApify) Live() bool       { return false }
func (noApify) SearchInstagram(context.Context, string) ([]string, error) {
	return nil, platform.NotConfigured("Apify", "/connections#apify")
}

func newApify(_ *platform.Deps, e Env) (real, fake Apify) {
	if e.ApifyToken != "" {
		return newHTTPApify(e.ApifyToken), fakeApify{}
	}
	return noApify{}, fakeApify{}
}

// SetApify replaces the Apify client for every scope (tests).
func (s *Service) SetApify(a Apify) { s.apifySet = a }
