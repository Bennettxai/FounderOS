package storage

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// s3MinPartSize is S3's smallest multipart part (every part but the last).
const s3MinPartSize int64 = 5 << 20

// S3 stores objects in one bucket of any S3-compatible service
// (FOS_STORAGE=s3). Keys are the same <workspace>/<module>/<id>/<name> keys
// Local uses. Media still streams through Go's signed media route; nothing
// hands out bucket URLs.
type S3 struct {
	c      *minio.Client
	bucket string
}

// NewS3 builds the backend from FOS_S3_ENDPOINT, FOS_S3_BUCKET, FOS_S3_KEY
// and FOS_S3_SECRET. The endpoint is a URL (https://s3.example.com, or
// http://127.0.0.1:9000 for a local MinIO); a bare host means https. Missing
// settings answer ErrNotConfigured; nothing falls back to local.
func NewS3(cfg platform.Config) (Backend, error) {
	if cfg.S3Endpoint == "" || cfg.S3Bucket == "" || cfg.S3Key == "" || cfg.S3Secret == "" {
		return nil, ErrNotConfigured
	}
	raw := cfg.S3Endpoint
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, fmt.Errorf("storage: FOS_S3_ENDPOINT %q isn't an http(s) URL", cfg.S3Endpoint)
	}
	if u.Path != "" && u.Path != "/" {
		return nil, fmt.Errorf("storage: FOS_S3_ENDPOINT %q must not have a path; the bucket goes in FOS_S3_BUCKET", cfg.S3Endpoint)
	}
	c, err := minio.New(u.Host, &minio.Options{
		Creds:        credentials.NewStaticV4(cfg.S3Key, cfg.S3Secret, ""),
		Secure:       u.Scheme == "https",
		BucketLookup: minio.BucketLookupAuto,
	})
	if err != nil {
		return nil, fmt.Errorf("storage: s3 client: %w", err)
	}
	return &S3{c: c, bucket: cfg.S3Bucket}, nil
}

func (s *S3) key(key string) (string, error) {
	if _, err := ParseKey(key); err != nil {
		return "", err
	}
	return key, nil
}

func contentTypeOr(o PutOptions, key string) string {
	if o.ContentType != "" {
		return o.ContentType
	}
	return ContentTypeFor(key)
}

// Put writes r to key. Bodies over one 50 MB part go up as S3 multipart, so
// memory stays bounded by one part whatever the size; S3 makes the object
// visible only once it is complete.
func (s *S3) Put(ctx context.Context, key string, r io.Reader, o PutOptions) (Object, error) {
	k, err := s.key(key)
	if err != nil {
		return Object{}, err
	}
	if _, err := s.c.PutObject(ctx, s.bucket, k, ctxReader{ctx, r}, -1, minio.PutObjectOptions{
		ContentType: contentTypeOr(o, key), PartSize: uint64(MultipartPartSize),
	}); err != nil {
		return Object{}, mapS3Err(err)
	}
	return s.Stat(ctx, key)
}

// PutMultipart writes r as S3 multipart in parts of o.PartSize (default
// 50 MB, raised to S3's 5 MB floor). Parts counts the parts sent: a body
// under one part goes up whole and counts as 1.
func (s *S3) PutMultipart(ctx context.Context, key string, r io.Reader, o PutOptions) (Object, error) {
	k, err := s.key(key)
	if err != nil {
		return Object{}, err
	}
	size := o.PartSize
	if size <= 0 {
		size = MultipartPartSize
	}
	if size < s3MinPartSize {
		size = s3MinPartSize
	}
	info, err := s.c.PutObject(ctx, s.bucket, k, ctxReader{ctx, r}, -1, minio.PutObjectOptions{
		ContentType: contentTypeOr(o, key), PartSize: uint64(size),
	})
	if err != nil {
		return Object{}, mapS3Err(err)
	}
	obj, err := s.Stat(ctx, key)
	if err != nil {
		return obj, err
	}
	obj.Parts = int((info.Size + size - 1) / size)
	if obj.Parts < 1 {
		obj.Parts = 1
	}
	return obj, nil
}

// Get opens key, optionally at a byte range (validated against the object's
// size the same way Local does).
func (s *S3) Get(ctx context.Context, key string, rng *Range) (io.ReadCloser, Object, error) {
	obj, err := s.Stat(ctx, key)
	if err != nil {
		return nil, obj, err
	}
	var opts minio.GetObjectOptions
	if rng != nil {
		if rng.Start < 0 || rng.End >= obj.Size || rng.Start > rng.End {
			return nil, obj, ErrRangeNotSatisfy
		}
		if err := opts.SetRange(rng.Start, rng.End); err != nil {
			return nil, obj, ErrRangeNotSatisfy
		}
	}
	rc, err := s.c.GetObject(ctx, s.bucket, key, opts)
	if err != nil {
		return nil, obj, mapS3Err(err)
	}
	return rc, obj, nil
}

// Stat describes key.
func (s *S3) Stat(ctx context.Context, key string) (Object, error) {
	k, err := s.key(key)
	if err != nil {
		return Object{}, err
	}
	info, err := s.c.StatObject(ctx, s.bucket, k, minio.StatObjectOptions{})
	if err != nil {
		return Object{}, mapS3Err(err)
	}
	ct := info.ContentType
	if ct == "" || ct == "binary/octet-stream" {
		ct = ContentTypeFor(key)
	}
	return Object{Key: key, Size: info.Size, ContentType: ct, ModTime: info.LastModified.UTC()}, nil
}

// Delete removes key. Deleting a missing key is not an error.
func (s *S3) Delete(ctx context.Context, key string) error {
	k, err := s.key(key)
	if err != nil {
		return err
	}
	if err := s.c.RemoveObject(ctx, s.bucket, k, minio.RemoveObjectOptions{}); err != nil {
		if errors.Is(mapS3Err(err), ErrNotFound) {
			return nil
		}
		return mapS3Err(err)
	}
	return nil
}

// mapS3Err turns a missing object into ErrNotFound and keeps everything else
// (minio's errors carry the S3 code, never the secret).
func mapS3Err(err error) error {
	if err == nil {
		return nil
	}
	resp := minio.ToErrorResponse(err)
	if resp.Code == "NoSuchKey" || resp.Code == "NotFound" || resp.StatusCode == http.StatusNotFound && resp.Code != "NoSuchBucket" {
		return ErrNotFound
	}
	if resp.Code == "InvalidRange" || resp.StatusCode == http.StatusRequestedRangeNotSatisfiable {
		return ErrRangeNotSatisfy
	}
	return err
}
