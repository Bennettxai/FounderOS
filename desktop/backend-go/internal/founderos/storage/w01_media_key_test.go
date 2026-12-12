package storage

// FounderOS 2.1 W01-SEC-11b: media links are signed with FOS_MEDIA_KEY, split
// from SECRET_KEY (which keeps the session cookies). A token names its key by
// id; after a rotation the previous key (FOS_MEDIA_KEY_PREVIOUS) still
// verifies, and a link can't outlive the rotation by more than one link
// lifetime (MaxSignedTTL), so the previous key can then be dropped.

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

func TestMediaLinkKeyRotation(t *testing.T) {
	at := time.Now().UTC().Truncate(time.Second)
	now := func() time.Time { return at }
	key, err := Key(uuid.New(), "studio", "c1", "clip.mp4")
	if err != nil {
		t.Fatal(err)
	}
	store := func(secret, media, previous string) *Store {
		return NewStore(Options{SecretKey: secret, MediaKey: media, MediaKeyPrevious: previous, Now: now})
	}
	kid := func(tok string) string { return strings.Split(tok, ".")[1] }
	verifies := func(s *Store, tok string) bool { k, _, err := s.Verify(tok); return err == nil && k == key }

	// Before the rotation: key A signs.
	a := store("cookie-secret-1", "media-key-A", "")
	tokA, _, err := a.Sign(key, MaxSignedTTL)
	if err != nil || !strings.HasPrefix(tokA, "v2.") || !verifies(a, tokA) {
		t.Fatalf("sign under A: %q %v", tokA, err)
	}

	// Rotated: B signs, A still verifies.
	rotated := store("cookie-secret-1", "media-key-B", "media-key-A")
	tokB, _, err := rotated.Sign(key, MaxSignedTTL)
	if err != nil {
		t.Fatal(err)
	}
	if kid(tokB) == kid(tokA) {
		t.Fatal("the new key signs under the old key id")
	}
	if !verifies(rotated, tokA) || !verifies(rotated, tokB) {
		t.Fatal("after the rotation the previous key's link or the new key's link doesn't verify")
	}

	// Refused: the previous key dropped, A's links stop verifying.
	dropped := store("cookie-secret-1", "media-key-B", "")
	if _, _, err := dropped.Verify(tokA); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("A's link with A dropped: %v", err)
	}
	if !verifies(dropped, tokB) {
		t.Error("B's link stopped verifying")
	}

	// Refused: a key id nobody holds, and a known id with another key's MAC.
	if _, _, err := rotated.Verify(strings.Replace(tokB, "."+kid(tokB)+".", ".deadbeef.", 1)); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("unknown key id: %v", err)
	}
	if _, _, err := rotated.Verify(strings.Replace(tokA, "."+kid(tokA)+".", "."+kid(tokB)+".", 1)); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("A's MAC under B's id: %v", err)
	}

	// One link lifetime: A's longest link is expired 16 minutes on, and a
	// link signed (with a good MAC) on a clock an hour fast is refused, so
	// nothing under the previous key outlives the rotation by more than
	// MaxSignedTTL.
	later := NewStore(Options{SecretKey: "cookie-secret-1", MediaKey: "media-key-B", MediaKeyPrevious: "media-key-A", Now: func() time.Time { return at.Add(16 * time.Minute) }})
	if _, _, err := later.Verify(tokA); !errors.Is(err, ErrLinkExpired) {
		t.Errorf("A's link 16 minutes on: %v", err)
	}
	fast := NewStore(Options{MediaKey: "media-key-A", Now: func() time.Time { return at.Add(time.Hour) }})
	farTok, _, _ := fast.Sign(key, MaxSignedTTL)
	if _, _, err := rotated.Verify(farTok); !errors.Is(err, ErrLinkInvalid) {
		t.Errorf("a link expiring an hour past one lifetime: %v", err)
	}

	// The split: changing SECRET_KEY (the cookie key) leaves media links
	// alone, and SECRET_KEY can't mint a link once FOS_MEDIA_KEY is set.
	cookieRotated := store("cookie-secret-2", "media-key-B", "media-key-A")
	if !verifies(cookieRotated, tokB) || !verifies(cookieRotated, tokA) {
		t.Error("a SECRET_KEY change broke media links")
	}
	fromSecret := store("cookie-secret-1", "", "")
	secretTok, _, err := fromSecret.Sign(key, MaxSignedTTL)
	if err != nil {
		t.Fatal(err)
	}
	if verifies(rotated, secretTok) {
		t.Error("a link signed from SECRET_KEY verifies under FOS_MEDIA_KEY")
	}
	// The signing bytes are never SECRET_KEY's own HMAC key or the raw
	// media key (domain separated).
	for _, s := range []*Store{a, rotated, fromSecret} {
		for _, k := range s.keys {
			if hmac.Equal(k.key, []byte("cookie-secret-1")) || hmac.Equal(k.key, []byte("media-key-A")) || hmac.Equal(k.key, []byte("media-key-B")) {
				t.Error("a link key is a configured secret itself")
			}
		}
	}

	// Without FOS_MEDIA_KEY the key is derived from SECRET_KEY as before,
	// and a link in the old v1 form (no key id) still verifies for its
	// lifetime; with FOS_MEDIA_KEY set, a v1 link never does.
	if !verifies(fromSecret, secretTok) {
		t.Error("the SECRET_KEY-derived key doesn't verify its own link")
	}
	exp := strconv.FormatInt(at.Add(5*time.Minute).Unix(), 10)
	body := "v1." + base64.RawURLEncoding.EncodeToString([]byte(key)) + "." + exp
	legacyKey := hmac.New(sha256.New, []byte("cookie-secret-1"))
	legacyKey.Write([]byte("founderos/media-link/v1"))
	v1 := body + "." + mac(legacyKey.Sum(nil), body)
	if !verifies(fromSecret, v1) {
		t.Error("a v1 link signed before the split doesn't verify")
	}
	if verifies(rotated, v1) {
		t.Error("a v1 link verifies once FOS_MEDIA_KEY is set")
	}

	// A previous key alone is never a signing key.
	if _, _, err := store("", "", "media-key-A").Sign(key, MaxSignedTTL); !errors.Is(err, ErrNotConfigured) {
		t.Errorf("signing with only a previous key: %v", err)
	}

	// The config reads both names; every store built from it agrees.
	cfg := platform.ConfigFrom(func(k string) string {
		return map[string]string{"SECRET_KEY": "cookie-secret-1", "FOS_MEDIA_KEY": "media-key-B", "FOS_MEDIA_KEY_PREVIOUS": "media-key-A"}[k]
	})
	fromCfg := NewStore(OptionsFor(cfg, Options{Now: now}))
	if !verifies(fromCfg, tokA) || !verifies(fromCfg, tokB) {
		t.Error("a store built from the config doesn't hold both keys")
	}
	cfgTok, _, _ := fromCfg.Sign(key, time.Minute)
	if kid(cfgTok) != kid(tokB) {
		t.Error("the config's store signs with another key than FOS_MEDIA_KEY")
	}
}
