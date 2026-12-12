// Package storage is FounderOS media storage (SPEC §6.14): one Store over a
// backend (local now, s3 later), a read-only Google Drive resolver, and
// signed, expiring media links served by GET /api/v1/fos/media/:token.
//
// Keys are <workspace>/<module>/<id>/<name>. The module "drive" is reserved:
// <workspace>/drive/<fileId>/<name> points at a Drive file without copying it.
package storage

import (
	"context"
	"errors"
	"io"
	"mime"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"
)

// MultipartPartSize is the PutMultipart chunk size (§6.14: 50 MB).
const MultipartPartSize int64 = 50 << 20

// MaxSignedTTL is the longest a media link lives (§6.8: 15 min).
const MaxSignedTTL = 15 * time.Minute

// DriveModule is the reserved module segment for Drive-backed keys.
const DriveModule = "drive"

// Errors.
var (
	ErrNotFound        = errors.New("storage: not found")
	ErrBadKey          = errors.New("storage: invalid key")
	ErrReadOnly        = errors.New("storage: read-only source")
	ErrNotConfigured   = errors.New("storage: not configured")
	ErrRangeNotSatisfy = errors.New("storage: range not satisfiable")
	ErrLinkExpired     = errors.New("storage: media link expired")
	ErrLinkInvalid     = errors.New("storage: media link invalid")
)

// Object describes a stored object.
type Object struct {
	Key         string    `json:"key"`
	Size        int64     `json:"size"`
	ContentType string    `json:"content_type"`
	ModTime     time.Time `json:"mod_time"`
	Parts       int       `json:"parts,omitempty"` // PutMultipart only
}

// Range is an inclusive byte range [Start, End].
type Range struct {
	Start, End int64
}

// Len is the number of bytes in r.
func (r Range) Len() int64 { return r.End - r.Start + 1 }

// PutOptions tune a write.
type PutOptions struct {
	ContentType string // stored by s3; local derives it from the name
	PartSize    int64  // PutMultipart; 0 means MultipartPartSize
}

// Backend is a writable storage backend: Local (FOS_STORAGE=local, the
// default) or S3 (FOS_STORAGE=s3, any S3-compatible service).
type Backend interface {
	Put(ctx context.Context, key string, r io.Reader, o PutOptions) (Object, error)
	PutMultipart(ctx context.Context, key string, r io.Reader, o PutOptions) (Object, error)
	Get(ctx context.Context, key string, rng *Range) (io.ReadCloser, Object, error)
	Stat(ctx context.Context, key string) (Object, error)
	Delete(ctx context.Context, key string) error
}

// DriveResolver reads footage that stays in Google Drive, through the
// workspace's M10 Google connection. It is read-only.
type DriveResolver interface {
	Stat(ctx context.Context, workspaceID uuid.UUID, fileID string) (Object, error)
	Open(ctx context.Context, workspaceID uuid.UUID, fileID string, rng *Range) (io.ReadCloser, Object, error)
}

var (
	moduleRe = regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`)
	idRe     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)
)

// Key builds a validated key.
func Key(workspaceID uuid.UUID, module, id, name string) (string, error) {
	k := workspaceID.String() + "/" + module + "/" + id + "/" + name
	if _, err := ParseKey(k); err != nil {
		return "", err
	}
	return k, nil
}

// KeyParts is a parsed key.
type KeyParts struct {
	WorkspaceID uuid.UUID
	Module      string
	ID          string
	Name        string
}

// ParseKey validates a key and splits it. It refuses anything that could
// walk out of a workspace's folder: "..", ".", empty segments, backslashes,
// NUL and control bytes, absolute paths, and names starting with a dot.
func ParseKey(k string) (KeyParts, error) {
	var p KeyParts
	if k == "" || len(k) > 512 || strings.ContainsAny(k, "\\\x00") || path.Clean("/"+k) != "/"+k {
		return p, ErrBadKey
	}
	for _, r := range k {
		if r < 0x20 || r == 0x7f {
			return p, ErrBadKey
		}
	}
	seg := strings.Split(k, "/")
	if len(seg) != 4 {
		return p, ErrBadKey
	}
	ws, err := uuid.Parse(seg[0])
	if err != nil || ws.String() != seg[0] {
		return p, ErrBadKey
	}
	name := seg[3]
	if !moduleRe.MatchString(seg[1]) || !idRe.MatchString(seg[2]) ||
		name == "" || len(name) > 255 || strings.HasPrefix(name, ".") {
		return p, ErrBadKey
	}
	return KeyParts{WorkspaceID: ws, Module: seg[1], ID: seg[2], Name: name}, nil
}

// ContentTypeFor derives a content type from a name.
func ContentTypeFor(name string) string {
	if ct := mime.TypeByExtension(strings.ToLower(path.Ext(name))); ct != "" {
		return ct
	}
	return "application/octet-stream"
}
