package storage

import (
	"bytes"
	"context"
	"io"
	"sync"
	"time"

	"github.com/google/uuid"
)

// NotConfiguredDrive is the resolver until M10's Google connection exists:
// every read answers ErrNotConfigured (honest, never a fake file).
type NotConfiguredDrive struct{}

// Stat implements DriveResolver.
func (NotConfiguredDrive) Stat(context.Context, uuid.UUID, string) (Object, error) {
	return Object{}, ErrNotConfigured
}

// Open implements DriveResolver.
func (NotConfiguredDrive) Open(context.Context, uuid.UUID, string, *Range) (io.ReadCloser, Object, error) {
	return nil, Object{}, ErrNotConfigured
}

// FakeDrive is the `drive` fake (§6.13): an in-memory Drive folder per
// workspace. Tests and FOS_FAKES=drive use it.
type FakeDrive struct {
	mu    sync.RWMutex
	files map[uuid.UUID]map[string]fakeFile
}

type fakeFile struct {
	name string
	data []byte
	mod  time.Time
}

// NewFakeDrive builds an empty fake.
func NewFakeDrive() *FakeDrive { return &FakeDrive{files: map[uuid.UUID]map[string]fakeFile{}} }

// AddFile puts a file in workspace ws's fake Drive.
func (f *FakeDrive) AddFile(ws uuid.UUID, fileID, name string, data []byte) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.files[ws] == nil {
		f.files[ws] = map[string]fakeFile{}
	}
	f.files[ws][fileID] = fakeFile{name: name, data: append([]byte(nil), data...), mod: time.Now().UTC()}
}

func (f *FakeDrive) get(ws uuid.UUID, id string) (fakeFile, bool) {
	f.mu.RLock()
	defer f.mu.RUnlock()
	ff, ok := f.files[ws][id]
	return ff, ok
}

// Stat implements DriveResolver. Files are visible only to their workspace.
func (f *FakeDrive) Stat(_ context.Context, ws uuid.UUID, id string) (Object, error) {
	ff, ok := f.get(ws, id)
	if !ok {
		return Object{}, ErrNotFound
	}
	return Object{Size: int64(len(ff.data)), ContentType: ContentTypeFor(ff.name), ModTime: ff.mod}, nil
}

// Open implements DriveResolver with Range support.
func (f *FakeDrive) Open(ctx context.Context, ws uuid.UUID, id string, rng *Range) (io.ReadCloser, Object, error) {
	o, err := f.Stat(ctx, ws, id)
	if err != nil {
		return nil, o, err
	}
	ff, _ := f.get(ws, id)
	data := ff.data
	if rng != nil {
		if rng.Start < 0 || rng.End >= o.Size || rng.Start > rng.End {
			return nil, o, ErrRangeNotSatisfy
		}
		data = data[rng.Start : rng.End+1]
	}
	return io.NopCloser(bytes.NewReader(data)), o, nil
}
