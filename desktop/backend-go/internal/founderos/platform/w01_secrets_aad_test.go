package platform

// FounderOS 2.1 W01-SEC-11a (migration 222): fos_workspace_secrets rows name
// their key (key_id) and are sealed with AAD '<workspace>/<slug>/<name>'
// (aad_version 1), so a value sealed for one place doesn't open in another.
// Rows sealed before 222 (aad_version 0) still open, and Reseal moves them,
// once.

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/security"
)

func TestSealedValueBoundToWorkspace(t *testing.T) {
	e := newEnv(t)
	key, err := security.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	sec := NewSecrets(e.pool, key)
	a, b := e.tenant("aad-a"), e.tenant("aad-b")
	ctxA, ctxB := spendCtx(e, a), spendCtx(e, b)
	const value = "sk_live_bound_to_workspace_a_7731"
	m, err := sec.Put(ctxA, "stripe", "STRIPE_SECRET_KEY", value)
	if err != nil {
		t.Fatal(err)
	}
	var keyID string
	var aadVersion int16
	var nonce, ct []byte
	if err := e.pool.QueryRow(context.Background(), `SELECT key_id, aad_version, nonce, ciphertext FROM fos_workspace_secrets WHERE id = $1`, m.ID).
		Scan(&keyID, &aadVersion, &nonce, &ct); err != nil {
		t.Fatal(err)
	}
	if keyID != SecretKeyID || aadVersion != 1 {
		t.Fatalf("stored key_id %q aad_version %d, want %q 1", keyID, aadVersion, SecretKeyID)
	}
	if got, _, err := sec.Get(ctxA, "stripe", "STRIPE_SECRET_KEY"); err != nil || got != value {
		t.Fatalf("A reads its own: %q %v", got, err)
	}

	// The same bytes, opened under B's AAD (or another slug or name), fail.
	if _, err := sec.Open(b.ws, "stripe", "STRIPE_SECRET_KEY", keyID, aadVersion, nonce, ct); !errors.Is(err, ErrSecretSealedElsewhere) {
		t.Errorf("opened under B's workspace: %v", err)
	}
	if _, err := sec.Open(a.ws, "apify", "STRIPE_SECRET_KEY", keyID, aadVersion, nonce, ct); !errors.Is(err, ErrSecretSealedElsewhere) {
		t.Errorf("opened under another slug: %v", err)
	}
	if _, err := sec.Open(a.ws, "stripe", "OTHER", keyID, aadVersion, nonce, ct); !errors.Is(err, ErrSecretSealedElsewhere) {
		t.Errorf("opened under another name: %v", err)
	}
	// Downgrading the row to "no AAD" doesn't open it either.
	if _, err := sec.Open(a.ws, "stripe", "STRIPE_SECRET_KEY", keyID, 0, nonce, ct); err == nil {
		t.Error("opened with the AAD dropped")
	}
	if _, err := sec.Open(a.ws, "stripe", "STRIPE_SECRET_KEY", "v9", aadVersion, nonce, ct); err == nil {
		t.Error("opened under an unknown key id")
	}

	// A row copied straight into B (as the table owner could) is unreadable
	// to B, through Get and through connections' path alike.
	if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_workspace_secrets (workspace_id, slug, name, ciphertext, nonce, last4, key_id, aad_version)
		SELECT $2, slug, name, ciphertext, nonce, last4, key_id, aad_version FROM fos_workspace_secrets WHERE id = $1`, m.ID, b.ws); err != nil {
		t.Fatal(err)
	}
	got, _, err := sec.Get(ctxB, "stripe", "STRIPE_SECRET_KEY")
	if err == nil || got == value || !errors.Is(err, ErrSecretSealedElsewhere) {
		t.Fatalf("B opened A's copied value: %q %v", got, err)
	}
	// Same if the copy keeps aad_version 0 (pretending to be a legacy row).
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_workspace_secrets SET aad_version = 0 WHERE workspace_id = $1 AND slug = 'stripe'`, b.ws); err != nil {
		t.Fatal(err)
	}
	if got, _, err := sec.Get(ctxB, "stripe", "STRIPE_SECRET_KEY"); err == nil || got == value {
		t.Fatalf("B opened A's copy as a legacy row: %q %v", got, err)
	}
	// Renaming A's own row breaks it too (the name is in the AAD).
	if _, err := e.pool.Exec(context.Background(), `UPDATE fos_workspace_secrets SET name = 'RENAMED' WHERE id = $1`, m.ID); err != nil {
		t.Fatal(err)
	}
	if got, _, err := sec.Get(ctxA, "stripe", "RENAMED"); err == nil || got == value {
		t.Fatalf("a renamed row opened: %q %v", got, err)
	}
	if bytes.Contains(ct, []byte("bound_to_workspace")) {
		t.Fatal("stored in the clear")
	}
}

// legacySeal is how rows were sealed before migration 222: upstream's
// AES-256-GCM, nonce || ciphertext, no AAD.
func legacySeal(t *testing.T, keyB64, value string) (nonce, ct []byte) {
	t.Helper()
	k, _ := base64.StdEncoding.DecodeString(keyB64)
	block, err := aes.NewCipher(k)
	if err != nil {
		t.Fatal(err)
	}
	g, _ := cipher.NewGCM(block)
	nonce = make([]byte, g.NonceSize())
	_, _ = rand.Read(nonce)
	// Also prove upstream's helper made the same bytes shape.
	enc, err := security.NewTokenEncryption(keyB64)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := enc.EncryptBytes(value); err != nil {
		t.Fatal(err)
	}
	return nonce, g.Seal(nil, nonce, []byte(value), nil)
}

func TestResealIsIdempotent(t *testing.T) {
	e := newEnv(t)
	key, err := security.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	sec := NewSecrets(e.pool, key)
	a, b := e.tenant("reseal-a"), e.tenant("reseal-b")
	values := map[uuid.UUID]map[string]string{
		a.ws: {"oe/workspace_key": "oe_legacy_a_1111", "apify/APIFY_TOKEN": "apify_legacy_a_2222"},
		b.ws: {"oe/workspace_key": "oe_legacy_b_3333"},
	}
	for ws, kv := range values {
		for k, v := range kv {
			slug, name, _ := cut(k)
			nonce, ct := legacySeal(t, key, v)
			if _, err := e.pool.Exec(context.Background(), `INSERT INTO fos_workspace_secrets (workspace_id, slug, name, ciphertext, nonce, last4)
				VALUES ($1, $2, $3, $4, $5, right($6, 4))`, ws, slug, name, ct, nonce, v); err != nil {
				t.Fatal(err)
			}
		}
	}
	ctxs := map[uuid.UUID]context.Context{a.ws: spendCtx(e, a), b.ws: spendCtx(e, b)}
	read := func(ws uuid.UUID) {
		t.Helper()
		for k, want := range values[ws] {
			slug, name, _ := cut(k)
			if got, _, err := sec.Get(ctxs[ws], slug, name); err != nil || got != want {
				t.Fatalf("%s %s: %q %v, want %q", ws, k, got, err, want)
			}
		}
	}
	type row struct {
		ver       int16
		nonce, ct []byte
	}
	snapshot := func() map[string]row {
		out := map[string]row{}
		rows, err := e.pool.Query(context.Background(), `SELECT workspace_id::text || '/' || slug || '/' || name, aad_version, nonce, ciphertext FROM fos_workspace_secrets WHERE workspace_id = ANY($1)`, []uuid.UUID{a.ws, b.ws})
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var k string
			var r row
			if err := rows.Scan(&k, &r.ver, &r.nonce, &r.ct); err != nil {
				t.Fatal(err)
			}
			out[k] = r
		}
		return out
	}

	// Legacy rows open before the reseal.
	read(a.ws)
	read(b.ws)
	for k, r := range snapshot() {
		if r.ver != 0 {
			t.Fatalf("%s seeded at aad_version %d", k, r.ver)
		}
	}

	// First run: every row moves to 1 and still opens to the same value.
	if n, err := sec.Reseal(ctxs[a.ws]); err != nil || n != 2 {
		t.Fatalf("reseal A: %d %v, want 2", n, err)
	}
	if n, err := sec.Reseal(ctxs[b.ws]); err != nil || n != 1 {
		t.Fatalf("reseal B: %d %v, want 1", n, err)
	}
	after := snapshot()
	for k, r := range after {
		if r.ver != 1 {
			t.Errorf("%s at aad_version %d after the reseal", k, r.ver)
		}
	}
	read(a.ws)
	read(b.ws)

	// Second run: nothing to move, and not one byte changes.
	for ws, ctx := range ctxs {
		if n, err := sec.Reseal(ctx); err != nil || n != 0 {
			t.Fatalf("second reseal of %s: %d %v, want 0", ws, n, err)
		}
	}
	again := snapshot()
	for k, r := range after {
		if !bytes.Equal(again[k].ct, r.ct) || !bytes.Equal(again[k].nonce, r.nonce) || again[k].ver != r.ver {
			t.Errorf("%s changed on the second run", k)
		}
	}
	// The resealed rows are now bound: B's copy of A's row doesn't open.
	if _, err := sec.Open(b.ws, "oe", "workspace_key", SecretKeyID, 1, after[a.ws.String()+"/oe/workspace_key"].nonce, after[a.ws.String()+"/oe/workspace_key"].ct); err == nil {
		t.Error("a resealed row of A opened under B")
	}
	// The boot job does the same over every workspace and is a no-op now.
	d := NewDeps(e.d.Config, e.pool, nil, nil)
	d.Secrets = sec
	d.ResealAll(context.Background())
	final := snapshot()
	for k, r := range again {
		if !bytes.Equal(final[k].ct, r.ct) {
			t.Errorf("%s changed when the boot job ran again", k)
		}
	}
}

func cut(k string) (string, string, bool) {
	for i := 0; i < len(k); i++ {
		if k[i] == '/' {
			return k[:i], k[i+1:], true
		}
	}
	return k, "", false
}
