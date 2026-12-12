package storage

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Local stores objects as files under one root (FOS_STORAGE_DIR).
type Local struct {
	root string
}

// NewLocal opens (and creates) the root folder.
func NewLocal(root string) (*Local, error) {
	abs, err := filepath.Abs(root)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(abs, 0o750); err != nil {
		return nil, fmt.Errorf("storage root: %w", err)
	}
	if real, err := filepath.EvalSymlinks(abs); err == nil {
		abs = real
	}
	return &Local{root: abs}, nil
}

// Root is the absolute root folder.
func (l *Local) Root() string { return l.root }

// path maps a key to a file under root, refusing anything outside it.
func (l *Local) path(key string) (string, error) {
	if _, err := ParseKey(key); err != nil {
		return "", err
	}
	p := filepath.Join(l.root, filepath.FromSlash(key))
	if !strings.HasPrefix(p, l.root+string(filepath.Separator)) {
		return "", ErrBadKey
	}
	return p, nil
}

func tempName(dir, prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return filepath.Join(dir, prefix+hex.EncodeToString(b[:]))
}

// Put writes r to key atomically (temp file, fsync, rename).
func (l *Local) Put(ctx context.Context, key string, r io.Reader, _ PutOptions) (Object, error) {
	p, err := l.path(key)
	if err != nil {
		return Object{}, err
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return Object{}, err
	}
	tmp := tempName(filepath.Dir(p), ".fos-tmp-")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		return Object{}, err
	}
	defer os.Remove(tmp)
	if _, err := io.Copy(f, ctxReader{ctx, r}); err != nil {
		f.Close()
		return Object{}, err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return Object{}, err
	}
	if err := f.Close(); err != nil {
		return Object{}, err
	}
	if err := os.Rename(tmp, p); err != nil {
		return Object{}, err
	}
	return l.Stat(ctx, key)
}

// PutMultipart writes r in parts of o.PartSize (default 50 MB), each staged
// to disk, then assembles them and renames into place. Memory stays bounded
// by the copy buffer, whatever the file size.
func (l *Local) PutMultipart(ctx context.Context, key string, r io.Reader, o PutOptions) (Object, error) {
	p, err := l.path(key)
	if err != nil {
		return Object{}, err
	}
	size := o.PartSize
	if size <= 0 {
		size = MultipartPartSize
	}
	stage := tempName(filepath.Join(l.root, ".fos-multipart"), "up-")
	if err := os.MkdirAll(stage, 0o750); err != nil {
		return Object{}, err
	}
	defer os.RemoveAll(stage)

	var parts []string
	for n := 1; ; n++ {
		part := filepath.Join(stage, fmt.Sprintf("%06d", n))
		f, err := os.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
		if err != nil {
			return Object{}, err
		}
		w, err := io.CopyN(f, ctxReader{ctx, r}, size)
		cerr := f.Close()
		if err != nil && !errors.Is(err, io.EOF) {
			return Object{}, err
		}
		if cerr != nil {
			return Object{}, cerr
		}
		if w > 0 {
			parts = append(parts, part)
		}
		if w < size {
			break
		}
	}

	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return Object{}, err
	}
	tmp := tempName(filepath.Dir(p), ".fos-tmp-")
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o640)
	if err != nil {
		return Object{}, err
	}
	defer os.Remove(tmp)
	for _, part := range parts {
		in, err := os.Open(part)
		if err != nil {
			out.Close()
			return Object{}, err
		}
		_, err = io.Copy(out, in)
		in.Close()
		if err != nil {
			out.Close()
			return Object{}, err
		}
	}
	if err := out.Sync(); err != nil {
		out.Close()
		return Object{}, err
	}
	if err := out.Close(); err != nil {
		return Object{}, err
	}
	if err := os.Rename(tmp, p); err != nil {
		return Object{}, err
	}
	obj, err := l.Stat(ctx, key)
	obj.Parts = len(parts)
	return obj, err
}

// Get opens key, optionally at a byte range.
func (l *Local) Get(ctx context.Context, key string, rng *Range) (io.ReadCloser, Object, error) {
	obj, err := l.Stat(ctx, key)
	if err != nil {
		return nil, obj, err
	}
	p, _ := l.path(key)
	f, err := os.Open(p)
	if err != nil {
		return nil, obj, mapFSErr(err)
	}
	if rng == nil {
		return f, obj, nil
	}
	if rng.Start < 0 || rng.End >= obj.Size || rng.Start > rng.End {
		f.Close()
		return nil, obj, ErrRangeNotSatisfy
	}
	if _, err := f.Seek(rng.Start, io.SeekStart); err != nil {
		f.Close()
		return nil, obj, err
	}
	return struct {
		io.Reader
		io.Closer
	}{io.LimitReader(f, rng.Len()), f}, obj, nil
}

// Stat describes key.
func (l *Local) Stat(_ context.Context, key string) (Object, error) {
	p, err := l.path(key)
	if err != nil {
		return Object{}, err
	}
	fi, err := os.Lstat(p)
	if err != nil {
		return Object{}, mapFSErr(err)
	}
	if !fi.Mode().IsRegular() {
		return Object{}, ErrNotFound
	}
	return Object{Key: key, Size: fi.Size(), ContentType: ContentTypeFor(p), ModTime: fi.ModTime().UTC()}, nil
}

// Delete removes key. Deleting a missing key is not an error.
func (l *Local) Delete(_ context.Context, key string) error {
	p, err := l.path(key)
	if err != nil {
		return err
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return nil
}

func mapFSErr(err error) error {
	if errors.Is(err, fs.ErrNotExist) {
		return ErrNotFound
	}
	return err
}

// ctxReader stops a long copy when the request ends.
type ctxReader struct {
	ctx context.Context
	r   io.Reader
}

func (c ctxReader) Read(p []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.r.Read(p)
}
