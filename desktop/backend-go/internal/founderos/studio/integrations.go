package studio

import (
	"context"
	"errors"
	"io"
	"strings"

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

// Zernio is the posting client (the live one is in zernio.go).
type Zernio interface {
	State(ctx context.Context) string // live, key_saved, error, not_set_up
	Accounts(ctx context.Context) (map[string]ZernioAccount, error)
	Upload(ctx context.Context, f ZernioFile) (mediaURL string, err error)
	CreatePost(ctx context.Context, key string, p ZernioPostInput) (string, error)
	FindPost(ctx context.Context, key string) (string, error) // the newest one, however it went; "" when there is none
	GetPost(ctx context.Context, id string) (ZernioPostState, error)
	RetryPost(ctx context.Context, id string) error
}

// ZernioFile is one file to upload.
type ZernioFile struct {
	Name, ContentType string
	Size              int64
	Body              io.Reader
}

// ZernioPostInput is one video for one account per platform. It goes up at
// once, or at ScheduledFor when that is set.
type ZernioPostInput struct {
	Caption      string
	MediaURL     string
	Accounts     map[string]string
	Platforms    []string
	ScheduledFor string
	Timezone     string
}

// ZernioPostState is GET /posts/:id: the post, and how it went per platform.
type ZernioPostState struct {
	ID     string
	Status string
	Legs   map[string]ZernioLeg
}

// ZernioLeg is one platform of a post.
type ZernioLeg struct{ Status, URL, Error string }

// settled sorts out platforms: the ones that are up, whether Zernio is done
// with all of them, and, when it is, why any of them failed.
func (st ZernioPostState) settled(platforms []string) (up []string, done bool, err error) {
	over := false
	switch st.Status {
	case "published", "partial", "failed", "cancelled", "draft":
		over = true
	}
	var failed []string
	done = true
	for _, p := range platforms {
		leg := st.Legs[p]
		sending := leg.Status == "processing" || leg.Status == "uploading"
		switch {
		case leg.Status == "published":
			up = append(up, p)
		case leg.Status == "failed" || leg.Status == "cancelled" || (over && !sending):
			why := "not published"
			if st.Status == "draft" {
				why = "it is a draft in Zernio now, and may still go up from there"
			}
			failed = append(failed, p+": "+firstNonEmpty(leg.Error, why))
		default:
			done = false
		}
	}
	if !done || len(failed) == 0 {
		return up, done, nil
	}
	msg := strings.Join(failed, "; ")
	if len(up) > 0 {
		msg += " (already up on " + strings.Join(up, " and ") + ")"
	}
	return up, true, platform.UpstreamFailed("Zernio", errors.New(msg))
}

func (st ZernioPostState) urls() map[string]string {
	out := map[string]string{}
	for p, leg := range st.Legs {
		out[p] = leg.URL
	}
	return out
}

type notConfiguredZernio struct{}

func (notConfiguredZernio) State(context.Context) string { return string(platform.StateNotSetUp) }
func (notConfiguredZernio) Accounts(context.Context) (map[string]ZernioAccount, error) {
	return nil, platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) Upload(context.Context, ZernioFile) (string, error) {
	return "", platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) CreatePost(context.Context, string, ZernioPostInput) (string, error) {
	return "", platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) FindPost(context.Context, string) (string, error) {
	return "", platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) GetPost(context.Context, string) (ZernioPostState, error) {
	return ZernioPostState{}, platform.NotConfigured("Zernio", "/connections#zernio")
}
func (notConfiguredZernio) RetryPost(context.Context, string) error {
	return platform.NotConfigured("Zernio", "/connections#zernio")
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
func (z fakeZernio) Upload(ctx context.Context, f ZernioFile) (string, error) {
	up, media, err := z.Presign(ctx, f.Name, f.ContentType, f.Size)
	if err == nil {
		err = z.Put(ctx, up, f.Body)
	}
	return media, err
}
func (z fakeZernio) CreatePost(ctx context.Context, key string, p ZernioPostInput) (string, error) {
	return z.ZernioFake.CreatePost(ctx, key, p.Platforms, p.ScheduledFor)
}
func (z fakeZernio) GetPost(ctx context.Context, id string) (ZernioPostState, error) {
	p, err := z.ZernioFake.GetPost(ctx, id)
	switch {
	case errors.Is(err, fakes.ErrZernioKeyRevoked):
		err = platform.UpstreamFailed("Zernio (fake)", &zernioError{Call: "GET /posts/" + id, Status: 401, Message: "Bad key."})
	case errors.Is(err, fakes.ErrZernioUnknownPost):
		err = platform.UpstreamFailed("Zernio (fake)", &zernioError{Call: "GET /posts/" + id, Status: 404, Message: "Post not found"})
	}
	st := ZernioPostState{ID: p.ID, Status: p.Status, Legs: map[string]ZernioLeg{}}
	for name, u := range p.URLs {
		leg := ZernioLeg{Status: p.Status, URL: u}
		if msg, ok := p.Errors[name]; ok {
			leg = ZernioLeg{Status: "failed", Error: msg}
		} else if p.Status == "partial" {
			leg.Status = "published"
		}
		st.Legs[name] = leg
	}
	return st, err
}

func newZernio(_ *platform.Deps, e Env) (real, fake Zernio) {
	fake = fakeZernio{fakes.NewZernio()}
	if e.ZernioKey != "" {
		return newHTTPZernio(e.ZernioKey), fake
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
