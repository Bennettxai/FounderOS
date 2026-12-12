package compute

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// The MIOSA webhook receiver (M06-B17, §6.6). Polling stays the baseline:
// this run is local, so MIOSA reaches the receiver only when BASE_URL is
// public. It is off unless FOS_MIOSA_WEBHOOK_SECRET and
// FOS_MIOSA_WEBHOOK_SCHEME are both set; while off, a signed delivery gets
// 404 and the webhook is never registered with MIOSA.
//
// UNVERIFIED: MIOSA's event names, payload shape and signature scheme aren't
// documented (research/05 §3.6; BLOCKERS "MIOSA webhook docs"). The check
// here is a stub for the one scheme FounderOS assumes, "hmac-sha256": an
// X-Miosa-Signature header holding t=<unix seconds>,v1=<hex HMAC-SHA256 of
// "<t>.<raw body>">. W01-SEC-12b (research 06 F-13): the timestamp is signed
// and a delivery more than 5 minutes from the server's clock either way is
// refused, so a captured delivery can't be replayed later. The first live
// delivery decides the real scheme; the receiver stays off until then.

// WebhookSignatureHeader is the assumed signature header (UNVERIFIED).
const WebhookSignatureHeader = "X-Miosa-Signature"

// WebhookScheme is the only scheme the stub verifies (UNVERIFIED).
const WebhookScheme = "hmac-sha256"

// WebhookWindow is how far a delivery's signed timestamp may be from now.
const WebhookWindow = 5 * time.Minute

// WebhookEvents are the events FounderOS registers for (UNVERIFIED names).
var WebhookEvents = []string{"computer.status_changed", "sandbox.status_changed", "computer.deleted", "sandbox.deleted"}

const maxDelivery = 64 << 10

// webhookConfig reads the receiver's env; ok is false while it's off.
func webhookConfig() (secret string, ok bool) {
	secret = strings.TrimSpace(os.Getenv("FOS_MIOSA_WEBHOOK_SECRET"))
	scheme := strings.ToLower(strings.TrimSpace(os.Getenv("FOS_MIOSA_WEBHOOK_SCHEME")))
	return secret, secret != "" && scheme == WebhookScheme
}

// SignWebhook is the stub signature header for body, signed now (tests, and
// the fake).
func SignWebhook(secret string, body []byte) string {
	return SignWebhookAt(secret, time.Now(), body)
}

// SignWebhookAt is the stub signature header for body signed at at.
func SignWebhookAt(secret string, at time.Time, body []byte) string {
	ts := strconv.FormatInt(at.Unix(), 10)
	return "t=" + ts + ",v1=" + webhookMAC(secret, ts, body)
}

func webhookMAC(secret, ts string, body []byte) string {
	m := hmac.New(sha256.New, []byte(secret))
	m.Write([]byte(ts))
	m.Write([]byte("."))
	m.Write(body)
	return hex.EncodeToString(m.Sum(nil))
}

// verifySignature checks the header's MAC over its timestamp and the body,
// then the timestamp's distance from now. stale is true for a correctly
// signed delivery outside the window.
func verifySignature(secret, header string, body []byte, now time.Time) (ok, stale bool) {
	var ts, mac string
	for _, part := range strings.Split(strings.TrimSpace(header), ",") {
		k, v, _ := strings.Cut(strings.TrimSpace(part), "=")
		switch k {
		case "t":
			ts = v
		case "v1":
			mac = v
		}
	}
	unix, err := strconv.ParseInt(ts, 10, 64)
	if err != nil || mac == "" {
		return false, false
	}
	if !hmac.Equal([]byte(mac), []byte(webhookMAC(secret, ts, body))) {
		return false, false
	}
	d := now.Sub(time.Unix(unix, 0))
	if d > WebhookWindow || d < -WebhookWindow {
		return false, true
	}
	return true, false
}

// delivery is the assumed payload shape (UNVERIFIED).
type delivery struct {
	ID         string `json:"id"`
	DeliveryID string `json:"delivery_id"`
	Event      string `json:"event"`
	Type       string `json:"type"`
	Data       struct {
		ID       string            `json:"id"`
		Object   string            `json:"object"`
		Kind     string            `json:"kind"`
		Status   string            `json:"status"`
		Name     string            `json:"name"`
		Metadata map[string]string `json:"metadata"`
	} `json:"data"`
}

func (d delivery) id() string {
	if d.DeliveryID != "" {
		return d.DeliveryID
	}
	return d.ID
}

func (d delivery) event() string {
	if d.Event != "" {
		return d.Event
	}
	return d.Type
}

// hook is POST /api/v1/fos-hooks/miosa.
func (h *handlers) hook(c *gin.Context) {
	body, err := io.ReadAll(io.LimitReader(c.Request.Body, maxDelivery+1))
	if err != nil || len(body) > maxDelivery {
		platform.Fail(c, platform.BadRequest("invalid_body", "A delivery is at most 64 KB of JSON."))
		return
	}
	sig := c.GetHeader(WebhookSignatureHeader)
	if strings.TrimSpace(sig) == "" {
		// Unsigned is refused before anything else (it never learns whether
		// the receiver is on).
		platform.Fail(c, platform.Unauthorized("bad_signature", "The delivery isn't signed."))
		return
	}
	secret, on := webhookConfig()
	if !on {
		platform.Fail(c, platform.NotFound())
		return
	}
	ok, stale := verifySignature(secret, sig, body, h.s.now())
	if stale {
		platform.Fail(c, platform.Unauthorized("stale_delivery", "The delivery's signed time is more than 5 minutes from now."))
		return
	}
	if !ok {
		platform.Fail(c, platform.Unauthorized("bad_signature", "The delivery's signature doesn't match."))
		return
	}
	var d delivery
	if err := json.Unmarshal(body, &d); err != nil || d.id() == "" || d.Data.ID == "" {
		platform.Fail(c, platform.BadRequest("invalid_body", "The delivery needs an id and a data.id."))
		return
	}
	if err := h.s.Deliver(c.Request.Context(), d, body); err != nil {
		platform.Fail(c, err)
		return
	}
	c.Status(http.StatusNoContent)
}

// Deliver files one verified delivery: resolve its workspace, store it in
// the inbox (deduplicated on its id), and apply it like a poll with source
// webhook. A delivery whose workspace can't be resolved is logged and
// dropped, never stored without a workspace.
func (s *Service) Deliver(ctx context.Context, d delivery, raw []byte) error {
	ws, kind, ok := s.resolveDelivery(ctx, d)
	if !ok {
		s.log.Info("compute webhook: dropped a delivery with no workspace", "delivery", d.id(), "event", d.event())
		return nil
	}
	jctx := platform.JobScope(ctx, ws, "compute.webhook")
	var inboxID int64
	err := s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		err := tx.QueryRow(ctx, `INSERT INTO fos_compute_webhook_inbox (workspace_id, delivery_id, event, provider_id, payload, received_at)
			VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (workspace_id, delivery_id) DO NOTHING RETURNING id`,
			ws, d.id(), d.event(), d.Data.ID, raw, s.now()).Scan(&inboxID)
		if errors.Is(err, pgx.ErrNoRows) {
			inboxID = 0
			return nil
		}
		return err
	})
	if err != nil || inboxID == 0 {
		return err // a repeat delivery is acknowledged, not applied twice
	}
	applyErr := s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		var id uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM fos_computers WHERE provider_id = $1 AND kind = $2 AND deleted_at IS NULL`, d.Data.ID, kind).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil // not in the registry: Import offers it
		}
		if err != nil {
			return err
		}
		c, err := getComputer(ctx, tx, id, true)
		if err != nil {
			return err
		}
		raw := d.Data.Status
		if strings.HasSuffix(d.event(), ".deleted") && raw == "" {
			raw = "destroyed"
		}
		if raw == "" {
			return nil
		}
		return s.apply(ctx, tx, c, MapProvider(kind, raw), &raw, nil, "webhook")
	})
	_ = s.d.Tx(context.WithoutCancel(jctx), func(ctx context.Context, tx pgx.Tx) error {
		var msg *string
		if applyErr != nil {
			m := applyErr.Error()
			msg = &m
		}
		_, err := tx.Exec(ctx, `UPDATE fos_compute_webhook_inbox SET processed_at = $2, error = $3 WHERE id = $1`, inboxID, s.now(), msg)
		return err
	})
	if applyErr == nil {
		s.mu.Lock()
		s.lastHook = s.now()
		s.mu.Unlock()
	}
	return applyErr
}

// resolveDelivery finds the workspace from data.metadata.fos_workspace_id,
// else by reading the resource and its metadata, else from the full
// workspace UUID in its fos-<ws>- name, against the workspaces this install
// holds.
func (s *Service) resolveDelivery(ctx context.Context, d delivery) (uuid.UUID, Kind, bool) {
	kind := KindComputer
	obj := strings.ToLower(d.Data.Object + d.Data.Kind + d.event())
	if strings.Contains(obj, "sandbox") {
		kind = KindSandbox
	}
	meta, name := d.Data.Metadata, d.Data.Name
	if meta[miosa.WorkspaceTag] == "" && s.configured(ctx) {
		if kind == KindComputer {
			if cm, err := s.client().GetComputer(ctx, d.Data.ID); err == nil {
				meta, name = cm.Metadata, cm.Name
			} else if sb, err := s.client().GetSandbox(ctx, d.Data.ID); err == nil {
				meta, name, kind = sb.Metadata, sb.Name, KindSandbox
			}
		} else if sb, err := s.client().GetSandbox(ctx, d.Data.ID); err == nil {
			meta, name = sb.Metadata, sb.Name
		}
	}
	// W01-SEC-12a: the metadata tag, else the full workspace UUID in the
	// name, and only for a workspace this install holds. A name with only
	// the old 8-hex prefix resolves to nothing, so the delivery is dropped.
	id, err := uuid.Parse(tagOf(meta, name))
	if err != nil {
		return uuid.Nil, kind, false
	}
	ids, err := s.workspaces(ctx)
	if err != nil {
		return uuid.Nil, kind, false
	}
	for _, w := range ids {
		if w == id {
			return w, kind, true
		}
	}
	return uuid.Nil, kind, false
}

// webhooksHealthy reports a good delivery in the last 10 minutes (polling
// then slows to every 5 minutes; it never stops).
func (s *Service) webhooksHealthy() bool {
	if _, on := webhookConfig(); !on {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.lastHook.IsZero() && s.now().Sub(s.lastHook) < 10*time.Minute
}

// EnsureWebhook registers the receiver with MIOSA once per install, when
// it's on and BASE_URL is a public https address.
func (s *Service) EnsureWebhook(ctx context.Context) error {
	secret, on := webhookConfig()
	if !on || !s.configured(ctx) {
		return nil
	}
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("BASE_URL")), "/")
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "localhost" || strings.HasPrefix(u.Hostname(), "127.") {
		s.log.Info("compute webhook: on, but BASE_URL isn't a public https address, so it isn't registered; polling carries status")
		return nil
	}
	hookURL := base + platform.PrefixHooks + "/miosa"
	sum := sha256.Sum256([]byte(hookURL))
	return s.client().RegisterWebhook(ctx, hookURL, WebhookEvents, secret, fmt.Sprintf("fos-webhook-%x", sum[:8]))
}
