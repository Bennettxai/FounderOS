package fakes

// The Studio fakes (M02 §6.16): a Drive folder fake that grows md5s on the
// second listing (so the dump's stable rule can be tested), and a Zernio
// fake with idempotent posts. Both are in-memory and per workspace.

import (
	"bytes"
	"context"
	"crypto/md5"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"sort"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// DriveFile is one fake Drive file.
type DriveFile struct {
	ID          string
	Name        string
	Folder      string
	MimeType    string
	Size        int64
	MD5         string // empty until the file has been listed once (still uploading)
	CreatedTime time.Time
	data        []byte
	listed      int
}

// Drive is the `drive` fake: folders of files per workspace, Range reads.
type Drive struct {
	*Switch
	mu    sync.Mutex
	files map[uuid.UUID]map[string]*DriveFile
	// MD5OnList is the listing on which md5 appears (default 2: Drive gives
	// no md5 while a file uploads).
	MD5OnList int
	puts      map[uuid.UUID]map[string][]byte
}

// NewDrive builds an empty Drive fake.
func NewDrive() *Drive {
	return &Drive{Switch: NewSwitch(ScenarioFor(nil, "drive")), files: map[uuid.UUID]map[string]*DriveFile{}, MD5OnList: 2,
		puts: map[uuid.UUID]map[string][]byte{}}
}

// Add puts a file in a folder.
func (d *Drive) Add(ws uuid.UUID, folder, id, name string, data []byte, created time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.files[ws] == nil {
		d.files[ws] = map[string]*DriveFile{}
	}
	d.files[ws][id] = &DriveFile{ID: id, Name: name, Folder: folder, MimeType: storage.ContentTypeFor(name), Size: int64(len(data)),
		CreatedTime: created.UTC(), data: append([]byte(nil), data...)}
}

// Remove deletes a file.
func (d *Drive) Remove(ws uuid.UUID, id string) {
	d.mu.Lock()
	delete(d.files[ws], id)
	d.mu.Unlock()
}

// List lists a folder; a file's md5 shows from its MD5OnList-th listing.
func (d *Drive) List(ctx context.Context, ws uuid.UUID, folder string) ([]DriveFile, error) {
	if err := d.Apply(ctx, "Google Drive"); err != nil {
		return nil, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	out := []DriveFile{}
	for _, f := range d.files[ws] {
		if f.Folder != folder {
			continue
		}
		f.listed++
		cp := *f
		cp.data = nil
		if f.listed >= d.MD5OnList {
			sum := md5.Sum(f.data)
			cp.MD5 = hex.EncodeToString(sum[:])
		}
		out = append(out, cp)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// Upload stores a file the export job writes (Drive write scope).
func (d *Drive) Upload(_ context.Context, ws uuid.UUID, folder, name string, r io.Reader) (string, error) {
	b, err := io.ReadAll(r)
	if err != nil {
		return "", err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.puts[ws] == nil {
		d.puts[ws] = map[string][]byte{}
	}
	d.puts[ws][folder+"/"+name] = b
	return "fake-" + uuid.NewString()[:8], nil
}

// Uploaded returns what the export wrote (tests).
func (d *Drive) Uploaded(ws uuid.UUID, folder, name string) ([]byte, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	b, ok := d.puts[ws][folder+"/"+name]
	return b, ok
}

// Stat implements storage.DriveResolver.
func (d *Drive) Stat(_ context.Context, ws uuid.UUID, id string) (storage.Object, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	f, ok := d.files[ws][id]
	if !ok {
		return storage.Object{}, storage.ErrNotFound
	}
	return storage.Object{Size: f.Size, ContentType: f.MimeType, ModTime: f.CreatedTime}, nil
}

// Open implements storage.DriveResolver with Range support.
func (d *Drive) Open(ctx context.Context, ws uuid.UUID, id string, rng *storage.Range) (io.ReadCloser, storage.Object, error) {
	o, err := d.Stat(ctx, ws, id)
	if err != nil {
		return nil, o, err
	}
	d.mu.Lock()
	data := d.files[ws][id].data
	d.mu.Unlock()
	if rng != nil {
		if rng.Start < 0 || rng.End >= o.Size || rng.Start > rng.End {
			return nil, o, storage.ErrRangeNotSatisfy
		}
		data = data[rng.Start : rng.End+1]
	}
	return io.NopCloser(bytes.NewReader(data)), o, nil
}

// ---- Zernio ----

// ZernioAccount is one connected account.
type ZernioAccount struct{ ID, Name, Platform string }

// ZernioPost is a created post's state.
type ZernioPost struct {
	ID        string
	Status    string // scheduled, publishing, published, partial, failed
	URLs      map[string]string
	Errors    map[string]string // the platforms that failed, and why
	polls     int
	Scheduled string
}

// ZernioFake is the `zernio` fake: accounts, presign to a local sink,
// idempotent posts (the same key returns the same post), published after
// one poll (Hold and FailOn change that), and the error scenario.
type ZernioFake struct {
	*Service
	mu       sync.Mutex
	Accounts map[string]ZernioAccount
	posts    map[string]*ZernioPost
	byKey    map[string]string
	media    map[string][]byte
	failOn   map[string]string
	hold     bool
	n        int

	loseAnswer  bool
	keyRevoked  bool
	duringRetry func()
}

// NewZernio builds the fake with an Instagram and a Facebook account.
func NewZernio() *ZernioFake {
	return &ZernioFake{Service: NewService("zernio", "Zernio", nil), posts: map[string]*ZernioPost{}, byKey: map[string]string{}, media: map[string][]byte{},
		Accounts: map[string]ZernioAccount{"instagram": {ID: "acc_ig_fake", Name: "@fake.instagram", Platform: "instagram"},
			"facebook": {ID: "acc_fb_fake", Name: "Fake Facebook page", Platform: "facebook"}}}
}

// ListAccounts is GET /accounts.
func (z *ZernioFake) ListAccounts(ctx context.Context) (map[string]ZernioAccount, error) {
	if err := z.Do(ctx, "accounts", nil); err != nil {
		return nil, err
	}
	z.mu.Lock()
	defer z.mu.Unlock()
	out := map[string]ZernioAccount{}
	for k, v := range z.Accounts {
		out[k] = v
	}
	return out, nil
}

// Presign is POST /media/presign: a local sink URL.
func (z *ZernioFake) Presign(ctx context.Context, filename, ct string, size int64) (string, string, error) {
	if err := z.Do(ctx, "presign", filename); err != nil {
		return "", "", err
	}
	z.mu.Lock()
	z.n++
	n := z.n
	z.mu.Unlock()
	return fmt.Sprintf("fake://zernio/upload/%d", n), fmt.Sprintf("https://media.zernio.fake/%d/%s", n, filename), nil
}

// Put is the presigned PUT.
func (z *ZernioFake) Put(ctx context.Context, url string, r io.Reader) error {
	if err := z.Do(ctx, "put", url); err != nil {
		return err
	}
	b, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	z.mu.Lock()
	z.media[url] = b
	z.mu.Unlock()
	return nil
}

// ErrZernioUnknownPost is GetPost for an id it never made.
var ErrZernioUnknownPost = errors.New("zernio fake: unknown post")

// ErrZernioKeyRevoked is a read of a post with a key that no longer works.
var ErrZernioKeyRevoked = errors.New("zernio fake: key revoked")

// CreatePost is POST /posts with idempotency-key.
func (z *ZernioFake) CreatePost(ctx context.Context, key string, platforms []string, scheduled string) (string, error) {
	if err := z.Do(ctx, "post", key); err != nil {
		return "", err
	}
	z.mu.Lock()
	defer z.mu.Unlock()
	if id, ok := z.byKey[key]; ok {
		return id, nil
	}
	id := "post_" + uuid.NewString()[:8]
	urls := map[string]string{}
	for _, p := range platforms {
		urls[p] = "https://" + p + ".com/p/" + id
	}
	z.posts[id] = &ZernioPost{ID: id, Status: "publishing", URLs: urls, Scheduled: scheduled}
	z.byKey[key] = id
	if z.loseAnswer {
		return "", errors.New("zernio fake: timeout after the post was made")
	}
	return id, nil
}

// FindPost is GET /posts?externalId=key: the post made for key.
func (z *ZernioFake) FindPost(ctx context.Context, key string) (string, error) {
	if err := z.Do(ctx, "find", key); err != nil {
		return "", err
	}
	z.mu.Lock()
	defer z.mu.Unlock()
	return z.byKey[key], nil
}

// GetPost is GET /posts/:id: published after one poll.
func (z *ZernioFake) GetPost(ctx context.Context, id string) (ZernioPost, error) {
	if err := z.Do(ctx, "get", id); err != nil {
		return ZernioPost{}, err
	}
	z.mu.Lock()
	defer z.mu.Unlock()
	if z.keyRevoked {
		return ZernioPost{}, ErrZernioKeyRevoked
	}
	p, ok := z.posts[id]
	if !ok {
		return ZernioPost{}, ErrZernioUnknownPost
	}
	p.polls++
	if p.polls >= 1 && p.Status == "publishing" && !z.hold {
		p.Errors = map[string]string{}
		for name, msg := range z.failOn {
			if _, ok := p.URLs[name]; ok {
				p.Errors[name] = msg
			}
		}
		switch len(p.Errors) {
		case 0:
			p.Status = "published"
		case len(p.URLs):
			p.Status = "failed"
		default:
			p.Status = "partial"
		}
	}
	return *p, nil
}

// RetryPost is POST /posts/:id/retries.
func (z *ZernioFake) RetryPost(ctx context.Context, id string) error {
	if err := z.Do(ctx, "retry", id); err != nil {
		return err
	}
	z.mu.Lock()
	during := z.duringRetry
	z.mu.Unlock()
	if during != nil {
		during()
	}
	z.mu.Lock()
	defer z.mu.Unlock()
	p, ok := z.posts[id]
	if !ok {
		return ErrZernioUnknownPost
	}
	p.Status = "publishing"
	if z.loseAnswer {
		return errors.New("zernio fake: timeout after the retry was taken")
	}
	return nil
}

// SetStatus moves a post by hand, as someone in Zernio's dashboard does.
func (z *ZernioFake) SetStatus(id, status string) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.posts[id].Status = status
}

// Hold keeps posts publishing, as a slow platform does, until it's off.
func (z *ZernioFake) Hold(on bool) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.hold = on
}

// FailOn makes the platforms in errs refuse the posts published from now on;
// nil goes back to publishing everywhere.
func (z *ZernioFake) FailOn(errs map[string]string) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.failOn = errs
}

// Post returns a post (tests: the schedule it was made with).
func (z *ZernioFake) Post(id string) (ZernioPost, bool) {
	z.mu.Lock()
	defer z.mu.Unlock()
	p, ok := z.posts[id]
	if !ok {
		return ZernioPost{}, false
	}
	return *p, true
}

// PostCount is how many distinct posts exist (tests: "never a second one").
func (z *ZernioFake) PostCount() int {
	z.mu.Lock()
	defer z.mu.Unlock()
	return len(z.posts)
}

// LoseAnswers makes the posts that follow, and times out before saying so.
func (z *ZernioFake) LoseAnswers(on bool) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.loseAnswer = on
}

// RevokeKey refuses to read posts, as a revoked key does, until it's off.
func (z *ZernioFake) RevokeKey(on bool) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.keyRevoked = on
}

// DuringRetry runs fn while Zernio is taking a retry.
func (z *ZernioFake) DuringRetry(fn func()) {
	z.mu.Lock()
	defer z.mu.Unlock()
	z.duringRetry = fn
}
