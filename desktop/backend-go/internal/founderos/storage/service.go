package storage

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Store is the FounderOS media store: a backend for owned media, the Drive
// resolver for <ws>/drive/... keys, and the media-link signer.
type Store struct {
	backend Backend
	drive   DriveResolver
	keys    []linkKey // keys[0] signs; every key verifies
	legacy  []byte    // the v1 (no key id) key, only while FOS_MEDIA_KEY is unset
	now     func() time.Time
}

// linkKey is one media-link key and its public id.
type linkKey struct {
	id  string
	key []byte
}

// Options for NewStore.
type Options struct {
	Backend          Backend
	Drive            DriveResolver // nil: Drive keys answer ErrNotConfigured
	SecretKey        string        // SECRET_KEY; signs media links only while MediaKey is empty
	MediaKey         string        // FOS_MEDIA_KEY (W01-SEC-11b)
	MediaKeyPrevious string        // FOS_MEDIA_KEY_PREVIOUS: verifies, never signs
	Now              func() time.Time
}

// OptionsFor fills the signing keys from cfg (every Store built from the
// config uses the same keys, so a link one signs, the route verifies).
func OptionsFor(cfg platform.Config, o Options) Options {
	o.SecretKey, o.MediaKey, o.MediaKeyPrevious = cfg.SecretKey, cfg.MediaKey, cfg.MediaKeyPrevious
	return o
}

// deriveLinkKey domain-separates a configured secret into a media-link key,
// so the bytes that sign links are never the session cookie's HMAC key.
func deriveLinkKey(secret, label string) []byte {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(label))
	return m.Sum(nil)
}

// keyIDOf is a link key's public id: 8 hex of a hash of the key, so a token
// names its key without revealing anything about it.
func keyIDOf(key []byte) string {
	sum := sha256.Sum256(append([]byte("founderos/media-link/kid/"), key...))
	return hex.EncodeToString(sum[:4])
}

// NewStore builds a Store. W01-SEC-11b: media links are signed with
// FOS_MEDIA_KEY, split from SECRET_KEY (which keeps the session cookies), so
// either can rotate alone. FOS_MEDIA_KEY_PREVIOUS still verifies after a
// rotation; a link lives at most MaxSignedTTL, so the previous key can be
// dropped one link lifetime later. Without FOS_MEDIA_KEY the link key is
// derived from SECRET_KEY, as before.
func NewStore(o Options) *Store {
	s := &Store{backend: o.Backend, drive: o.Drive, now: o.Now}
	if s.drive == nil {
		s.drive = NotConfiguredDrive{}
	}
	if s.now == nil {
		s.now = time.Now
	}
	add := func(k []byte) {
		for _, have := range s.keys {
			if hmac.Equal(have.key, k) {
				return
			}
		}
		s.keys = append(s.keys, linkKey{id: keyIDOf(k), key: k})
	}
	switch {
	case o.MediaKey != "":
		add(deriveLinkKey(o.MediaKey, "founderos/media-link/v2"))
	case o.SecretKey != "":
		// Domain-separated from the session-cookie HMAC, which uses SECRET_KEY directly.
		k := deriveLinkKey(o.SecretKey, "founderos/media-link/v1")
		add(k)
		s.legacy = k
	}
	if len(s.keys) > 0 && o.MediaKeyPrevious != "" {
		add(deriveLinkKey(o.MediaKeyPrevious, "founderos/media-link/v2"))
	}
	return s
}

// New builds the Store the config asks for (FOS_STORAGE).
func New(cfg platform.Config, drive DriveResolver) (*Store, error) {
	var b Backend
	switch cfg.Storage {
	case "", "local":
		l, err := NewLocal(cfg.StorageDir)
		if err != nil {
			return nil, err
		}
		b = l
	case "s3":
		s3, err := NewS3(cfg)
		if err != nil {
			return nil, err
		}
		b = s3
	default:
		return nil, fmt.Errorf("storage: unknown FOS_STORAGE %q (local or s3)", cfg.Storage)
	}
	return NewStore(OptionsFor(cfg, Options{Backend: b, Drive: drive})), nil
}

// Backend returns the owned-media backend.
func (s *Store) Backend() Backend { return s.backend }

func (s *Store) owned(key string) (KeyParts, error) {
	p, err := ParseKey(key)
	if err != nil {
		return p, err
	}
	if p.Module == DriveModule {
		return p, ErrReadOnly
	}
	if s.backend == nil {
		return p, ErrNotConfigured
	}
	return p, nil
}

// Put stores r at key.
func (s *Store) Put(ctx context.Context, key string, r io.Reader, o PutOptions) (Object, error) {
	if _, err := s.owned(key); err != nil {
		return Object{}, err
	}
	return s.backend.Put(ctx, key, r, o)
}

// PutMultipart stores r at key in 50 MB parts.
func (s *Store) PutMultipart(ctx context.Context, key string, r io.Reader, o PutOptions) (Object, error) {
	if _, err := s.owned(key); err != nil {
		return Object{}, err
	}
	return s.backend.PutMultipart(ctx, key, r, o)
}

// Delete removes key (Drive keys are read-only).
func (s *Store) Delete(ctx context.Context, key string) error {
	if _, err := s.owned(key); err != nil {
		return err
	}
	return s.backend.Delete(ctx, key)
}

// Stat describes key, from the backend or Drive.
func (s *Store) Stat(ctx context.Context, key string) (Object, error) {
	p, err := ParseKey(key)
	if err != nil {
		return Object{}, err
	}
	if p.Module == DriveModule {
		o, err := s.drive.Stat(ctx, p.WorkspaceID, p.ID)
		o.Key = key
		return o, err
	}
	if s.backend == nil {
		return Object{}, ErrNotConfigured
	}
	return s.backend.Stat(ctx, key)
}

// Get reads key, optionally a byte range, from the backend or Drive.
func (s *Store) Get(ctx context.Context, key string, rng *Range) (io.ReadCloser, Object, error) {
	p, err := ParseKey(key)
	if err != nil {
		return nil, Object{}, err
	}
	if p.Module == DriveModule {
		rc, o, err := s.drive.Open(ctx, p.WorkspaceID, p.ID, rng)
		o.Key = key
		return rc, o, err
	}
	if s.backend == nil {
		return nil, Object{}, ErrNotConfigured
	}
	return s.backend.Get(ctx, key, rng)
}

// SignedURL returns a media link path for key, valid for ttl (at most and by
// default 15 min), and its expiry. The link is a bearer capability: whoever
// holds it can read that one object until it expires.
func (s *Store) SignedURL(key string, ttl time.Duration) (string, time.Time, error) {
	tok, exp, err := s.Sign(key, ttl)
	if err != nil {
		return "", time.Time{}, err
	}
	return platform.PrefixSession + "/media/" + tok, exp, nil
}

// Sign makes the token part of a media link: v2.<key id>.<key>.<expiry>.<mac>.
func (s *Store) Sign(key string, ttl time.Duration) (string, time.Time, error) {
	if len(s.keys) == 0 {
		return "", time.Time{}, ErrNotConfigured
	}
	if _, err := ParseKey(key); err != nil {
		return "", time.Time{}, err
	}
	if ttl <= 0 || ttl > MaxSignedTTL {
		ttl = MaxSignedTTL
	}
	k := s.keys[0]
	exp := s.now().Add(ttl).UTC().Truncate(time.Second)
	body := "v2." + k.id + "." + base64.RawURLEncoding.EncodeToString([]byte(key)) + "." + strconv.FormatInt(exp.Unix(), 10)
	return body + "." + mac(k.key, body), exp, nil
}

// clockSkew is how far past now+MaxSignedTTL an expiry may sit (signers on
// another clock).
const clockSkew = time.Minute

// Verify checks a token and returns its key. The signature is checked before
// the expiry, so a forged token never learns anything. An expiry further out
// than one link lifetime is refused even with a good signature, so a link
// made under the previous key can't outlive the rotation by more than that.
func (s *Store) Verify(token string) (string, time.Time, error) {
	if len(s.keys) == 0 {
		return "", time.Time{}, ErrNotConfigured
	}
	parts := strings.Split(token, ".")
	var keyB64, expStr string
	switch {
	case len(parts) == 5 && parts[0] == "v2":
		var k *linkKey
		for i := range s.keys {
			if s.keys[i].id == parts[1] {
				k = &s.keys[i]
			}
		}
		if k == nil {
			return "", time.Time{}, ErrLinkInvalid
		}
		if !hmac.Equal([]byte(parts[4]), []byte(mac(k.key, strings.Join(parts[:4], ".")))) {
			return "", time.Time{}, ErrLinkInvalid
		}
		keyB64, expStr = parts[2], parts[3]
	case len(parts) == 4 && parts[0] == "v1" && s.legacy != nil:
		// Links signed before W01-SEC-11b, still verified while the key is
		// derived from SECRET_KEY (they all expire within MaxSignedTTL).
		if !hmac.Equal([]byte(parts[3]), []byte(mac(s.legacy, strings.Join(parts[:3], ".")))) {
			return "", time.Time{}, ErrLinkInvalid
		}
		keyB64, expStr = parts[1], parts[2]
	default:
		return "", time.Time{}, ErrLinkInvalid
	}
	raw, err := base64.RawURLEncoding.DecodeString(keyB64)
	if err != nil {
		return "", time.Time{}, ErrLinkInvalid
	}
	unix, err := strconv.ParseInt(expStr, 10, 64)
	if err != nil {
		return "", time.Time{}, ErrLinkInvalid
	}
	exp := time.Unix(unix, 0).UTC()
	now := s.now()
	if exp.After(now.Add(MaxSignedTTL + clockSkew)) {
		return "", exp, ErrLinkInvalid
	}
	if !now.Before(exp) {
		return "", exp, ErrLinkExpired
	}
	key := string(raw)
	if _, err := ParseKey(key); err != nil {
		return "", exp, ErrLinkInvalid
	}
	return key, exp, nil
}

func mac(key []byte, body string) string {
	m := hmac.New(sha256.New, key)
	m.Write([]byte(body))
	return base64.RawURLEncoding.EncodeToString(m.Sum(nil))
}

// apiError maps storage errors to §6.3 errors.
func apiError(err error) error {
	switch {
	case errors.Is(err, ErrLinkExpired):
		return platform.Forbidden("media_link_expired", "This media link has expired. Reload to get a fresh one.")
	case errors.Is(err, ErrLinkInvalid), errors.Is(err, ErrBadKey):
		return platform.Forbidden("media_link_invalid", "This media link isn't valid.")
	case errors.Is(err, ErrNotFound):
		return platform.NotFound()
	case errors.Is(err, ErrNotConfigured):
		return platform.NotConfigured("Media storage", "/settings")
	case errors.Is(err, ErrReadOnly):
		return platform.Conflict("read_only_source", "This file lives in Google Drive and is read-only here.")
	}
	return platform.Internal(err)
}
