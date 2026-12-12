package platform

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Secrets is the per-workspace key store (SPEC §6.8): fos_workspace_secrets,
// sealed with AES-256-GCM under TOKEN_ENCRYPTION_KEY (the same key and
// cipher as upstream's helper). Values never reach the renderer or a log;
// only last4 and metadata leave.
//
// W01-SEC-11a (migration 222): each row names its key (key_id, 'v1' is
// TOKEN_ENCRYPTION_KEY) and is sealed with additional data
// '<workspace_id>/<slug>/<name>' (aad_version 1), so the cipher itself binds
// a value to its place: a row copied to another workspace, slug or name
// doesn't open. RLS still binds the row too. Rows sealed before 222 have
// aad_version 0 and open without AAD until Reseal moves them.
type Secrets struct {
	db   Beginner
	keys map[string]cipher.AEAD // key id -> cipher
	err  error
}

// SecretKeyID is the key new values are sealed under.
const SecretKeyID = "v1"

// AAD versions (fos_workspace_secrets.aad_version).
const (
	aadNone  int16 = 0
	aadBound int16 = 1
)

// SecretAAD is the additional data a secret is sealed with: where it lives.
func SecretAAD(ws uuid.UUID, slug, name string) []byte {
	return []byte(ws.String() + "/" + slug + "/" + name)
}

// ErrSecretSealedElsewhere means the value didn't open under this row's
// workspace, slug and name: it was sealed for another place, or tampered.
var ErrSecretSealedElsewhere = errors.New("the secret doesn't open here: it was sealed for another workspace, service or name")

// SecretMeta is what may be shown about a secret.
type SecretMeta struct {
	ID          uuid.UUID  `json:"id"`
	Slug        string     `json:"slug"`
	Name        string     `json:"name"`
	Last4       *string    `json:"last4"`
	VerifiedAt  *time.Time `json:"verified_at"`
	VerifyError *string    `json:"verify_error"`
	CreatedBy   *string    `json:"created_by"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

// ErrSecretNotFound means no such secret in this workspace.
var ErrSecretNotFound = errors.New("secret not found")

// NewSecrets builds the store. A missing or bad TOKEN_ENCRYPTION_KEY makes
// every call answer 503 not_configured.
func NewSecrets(db Beginner, tokenEncryptionKey string) *Secrets {
	s := &Secrets{db: db}
	if tokenEncryptionKey == "" {
		s.err = NotConfigured("Workspace key storage (TOKEN_ENCRYPTION_KEY)", "")
		return s
	}
	aead, err := newAEAD(tokenEncryptionKey)
	if err != nil {
		s.err = NotConfigured("Workspace key storage (TOKEN_ENCRYPTION_KEY is invalid)", "")
		return s
	}
	s.keys = map[string]cipher.AEAD{SecretKeyID: aead}
	return s
}

// newAEAD is AES-256-GCM from a base64 32-byte key, as upstream's
// security.NewTokenEncryption builds it (so rows it sealed still open).
func newAEAD(keyBase64 string) (cipher.AEAD, error) {
	key, err := base64.StdEncoding.DecodeString(keyBase64)
	if err != nil || len(key) != 32 {
		return nil, errors.New("TOKEN_ENCRYPTION_KEY must be a base64 32-byte key")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Ready reports whether secrets can be stored.
func (s *Secrets) Ready() error { return s.err }

const gcmNonceSize = 12

// seal seals value for (ws, slug, name) under the current key.
func (s *Secrets) seal(ws uuid.UUID, slug, name, value string) (nonce, ct []byte, err error) {
	aead := s.keys[SecretKeyID]
	nonce = make([]byte, gcmNonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return nil, nil, fmt.Errorf("seal secret: %w", err)
	}
	return nonce, aead.Seal(nil, nonce, []byte(value), SecretAAD(ws, slug, name)), nil
}

// Open opens a sealed row of workspace ws. Modules that read the table
// themselves (connections) open through here, never with their own cipher.
func (s *Secrets) Open(ws uuid.UUID, slug, name, keyID string, aadVersion int16, nonce, ct []byte) (string, error) {
	if s.err != nil {
		return "", s.err
	}
	aead, ok := s.keys[keyID]
	if !ok {
		return "", fmt.Errorf("open secret %s/%s: unknown key id %q", slug, name, keyID)
	}
	if len(nonce) != gcmNonceSize {
		return "", fmt.Errorf("open secret %s/%s: bad nonce", slug, name)
	}
	var aad []byte
	switch aadVersion {
	case aadNone:
	case aadBound:
		aad = SecretAAD(ws, slug, name)
	default:
		return "", fmt.Errorf("open secret %s/%s: unknown aad_version %d", slug, name, aadVersion)
	}
	plain, err := aead.Open(nil, nonce, ct, aad)
	if err != nil {
		return "", fmt.Errorf("open secret %s/%s: %w", slug, name, ErrSecretSealedElsewhere)
	}
	return string(plain), nil
}

// Put seals and stores value under (slug, name), replacing any old value.
func (s *Secrets) Put(ctx context.Context, slug, name, value string) (SecretMeta, error) {
	if s.err != nil {
		return SecretMeta{}, s.err
	}
	if value == "" {
		return SecretMeta{}, BadRequest("secret_empty", "The key is empty.")
	}
	last4 := value
	if len(last4) > 4 {
		last4 = last4[len(last4)-4:]
	}
	sc, _ := ScopeFrom(ctx)
	by := ""
	if k, id := sc.ActorRef(); id != "" {
		by = string(k) + ":" + id
	}
	var m SecretMeta
	err := WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := ScopeFrom(ctx)
		nonce, ct, err := s.seal(sc.WorkspaceID, slug, name, value)
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
			INSERT INTO fos_workspace_secrets (workspace_id, slug, name, ciphertext, nonce, last4, created_by, key_id, aad_version)
			VALUES (nullif(current_setting('app.workspace_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8)
			ON CONFLICT (workspace_id, slug, name) DO UPDATE
				SET ciphertext = EXCLUDED.ciphertext, nonce = EXCLUDED.nonce, last4 = EXCLUDED.last4,
				    key_id = EXCLUDED.key_id, aad_version = EXCLUDED.aad_version,
				    verified_at = NULL, verify_error = NULL
			RETURNING id, slug, name, last4, verified_at, verify_error, created_by, created_at, updated_at`,
			slug, name, ct, nonce, last4, nullable(by), SecretKeyID, aadBound).Scan(&m.ID, &m.Slug, &m.Name, &m.Last4, &m.VerifiedAt, &m.VerifyError, &m.CreatedBy, &m.CreatedAt, &m.UpdatedAt)
	})
	return m, err
}

// Get opens the secret. ErrSecretNotFound when absent.
func (s *Secrets) Get(ctx context.Context, slug, name string) (string, SecretMeta, error) {
	if s.err != nil {
		return "", SecretMeta{}, s.err
	}
	var m SecretMeta
	var ws uuid.UUID
	var keyID string
	var aadVersion int16
	var ct, nonce []byte
	err := WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `
			SELECT id, slug, name, last4, verified_at, verify_error, created_by, created_at, updated_at, ciphertext, nonce,
			       workspace_id, key_id, aad_version
			FROM fos_workspace_secrets WHERE slug = $1 AND name = $2`, slug, name).
			Scan(&m.ID, &m.Slug, &m.Name, &m.Last4, &m.VerifiedAt, &m.VerifyError, &m.CreatedBy, &m.CreatedAt, &m.UpdatedAt, &ct, &nonce,
				&ws, &keyID, &aadVersion)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", SecretMeta{}, ErrSecretNotFound
	}
	if err != nil {
		return "", SecretMeta{}, err
	}
	// The AAD is where the caller is looking, so a row that reached this
	// workspace any other way than being sealed here doesn't open.
	if sc, ok := ScopeFrom(ctx); ok && sc.WorkspaceID != uuid.Nil {
		ws = sc.WorkspaceID
	}
	v, err := s.Open(ws, m.Slug, m.Name, keyID, aadVersion, nonce, ct)
	if err != nil {
		return "", m, err
	}
	return v, m, nil
}

// Reseal moves the current workspace's rows sealed without AAD
// (aad_version 0) to the bound form (W01-SEC-11a's one-time job). A row
// already at 1 is never touched, so running it again changes nothing. It
// returns how many rows it moved.
func (s *Secrets) Reseal(ctx context.Context) (int, error) {
	if s.err != nil {
		return 0, s.err
	}
	moved := 0
	err := WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		sc, _ := ScopeFrom(ctx)
		rows, err := tx.Query(ctx, `SELECT id, slug, name, key_id, nonce, ciphertext FROM fos_workspace_secrets
			WHERE aad_version = 0 ORDER BY id FOR UPDATE`)
		if err != nil {
			return err
		}
		type legacy struct {
			id                uuid.UUID
			slug, name, keyID string
			nonce, ct         []byte
		}
		var todo []legacy
		for rows.Next() {
			var r legacy
			if err := rows.Scan(&r.id, &r.slug, &r.name, &r.keyID, &r.nonce, &r.ct); err != nil {
				rows.Close()
				return err
			}
			todo = append(todo, r)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		for _, r := range todo {
			plain, err := s.Open(sc.WorkspaceID, r.slug, r.name, r.keyID, aadNone, r.nonce, r.ct)
			if err != nil {
				return err // a row that doesn't open stays as it is; the job reports it
			}
			nonce, ct, err := s.seal(sc.WorkspaceID, r.slug, r.name, plain)
			if err != nil {
				return err
			}
			tag, err := tx.Exec(ctx, `UPDATE fos_workspace_secrets SET ciphertext = $2, nonce = $3, key_id = $4, aad_version = $5
				WHERE id = $1 AND aad_version = 0`, r.id, ct, nonce, SecretKeyID, aadBound)
			if err != nil {
				return err
			}
			moved += int(tag.RowsAffected())
		}
		return nil
	})
	return moved, err
}

// ResealAll runs Reseal in every workspace (at boot). Failures are logged
// per workspace; the rows stay readable at aad_version 0.
func (d *Deps) ResealAll(ctx context.Context) {
	if d.Secrets == nil || d.Secrets.Ready() != nil || d.DB == nil {
		return
	}
	ids, err := workspaceIDs(ctx, d.DB)
	if err != nil {
		d.Log.Warn("fos secrets reseal: list workspaces", "err", err)
		return
	}
	total := 0
	for _, ws := range ids {
		n, err := d.Secrets.Reseal(JobScope(ctx, ws, "platform.secrets_reseal"))
		if err != nil {
			d.Log.Warn("fos secrets reseal", "workspace", ws, "err", err)
			continue
		}
		total += n
	}
	if total > 0 {
		d.Log.Info("fos secrets reseal: bound sealed keys to their workspace", "rows", total)
	}
}

// MarkVerified records a verification result (nil error means verified now).
func (s *Secrets) MarkVerified(ctx context.Context, slug, name string, verifyErr error) error {
	if s.err != nil {
		return s.err
	}
	return WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if verifyErr == nil {
			_, err = tx.Exec(ctx, `UPDATE fos_workspace_secrets SET verified_at = now(), verify_error = NULL WHERE slug = $1 AND name = $2`, slug, name)
		} else {
			msg := verifyErr.Error()
			if len(msg) > 500 {
				msg = msg[:500]
			}
			_, err = tx.Exec(ctx, `UPDATE fos_workspace_secrets SET verify_error = $3 WHERE slug = $1 AND name = $2`, slug, name, msg)
		}
		return err
	})
}

// Delete removes a secret (no error when absent).
func (s *Secrets) Delete(ctx context.Context, slug, name string) error {
	return WithWorkspaceTx(ctx, s.db, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM fos_workspace_secrets WHERE slug = $1 AND name = $2`, slug, name)
		return err
	})
}
