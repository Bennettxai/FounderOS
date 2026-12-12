package platform

import (
	"bytes"
	"context"
	"errors"
	"testing"

	"github.com/rhl/businessos-backend/internal/security"
)

func TestSecretsSealedPerWorkspace(t *testing.T) {
	e := newEnv(t)
	key, err := security.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	sec := NewSecrets(e.pool, key)
	a, b := e.tenant("sec-a"), e.tenant("sec-b")
	ctxA, ctxB := spendCtx(e, a), spendCtx(e, b)
	m, err := sec.Put(ctxA, "oe", "workspace_key", "oe_abc_supersecretvalue1234")
	if err != nil {
		t.Fatal(err)
	}
	if m.Last4 == nil || *m.Last4 != "1234" {
		t.Fatalf("last4 %v", m.Last4)
	}
	got, _, err := sec.Get(ctxA, "oe", "workspace_key")
	if err != nil || got != "oe_abc_supersecretvalue1234" {
		t.Fatalf("get %q %v", got, err)
	}
	// Stored sealed, never in the clear.
	var ct []byte
	if err := e.pool.QueryRow(context.Background(), `SELECT ciphertext FROM fos_workspace_secrets WHERE id = $1`, m.ID).Scan(&ct); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(ct, []byte("supersecret")) {
		t.Fatal("secret stored in the clear")
	}
	if _, _, err := sec.Get(ctxB, "oe", "workspace_key"); !errors.Is(err, ErrSecretNotFound) {
		t.Fatalf("other workspace read: %v", err)
	}
	// Replace, verify, delete.
	if _, err := sec.Put(ctxA, "oe", "workspace_key", "second-value-9999"); err != nil {
		t.Fatal(err)
	}
	if err := sec.MarkVerified(ctxA, "oe", "workspace_key", nil); err != nil {
		t.Fatal(err)
	}
	v, meta, _ := sec.Get(ctxA, "oe", "workspace_key")
	if v != "second-value-9999" || meta.VerifiedAt == nil {
		t.Fatalf("after replace %q %+v", v, meta)
	}
	if err := sec.Delete(ctxA, "oe", "workspace_key"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := sec.Get(ctxA, "oe", "workspace_key"); !errors.Is(err, ErrSecretNotFound) {
		t.Fatalf("after delete: %v", err)
	}
	// No key configured: 503 not_configured, never a plaintext fallback.
	_, err = NewSecrets(e.pool, "").Put(ctxA, "oe", "k", "v")
	wantCode(t, err, 503, "not_configured")
}
