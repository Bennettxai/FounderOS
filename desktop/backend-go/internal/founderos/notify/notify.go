// Package notify is FounderOS's one notifier (spec/v2/workstreams/W14-mobile.md
// §4.5). Every FounderOS notice (usage alerts, Compute notices, approvals,
// chat replies, edits ready for review) goes through Service.Notify, which
//
//  1. writes one upstream notifications row per person, with metadata.href
//     (the bell and /notifications list it), then
//  2. hands each row to upstream's NotificationDispatcher, which follows the
//     person's per-type settings and quiet hours (notification_dispatcher.go)
//     and, when VAPID keys are set, sends Web Push through upstream's
//     WebPushService (SetWebPushService). No upstream file changes.
//
// The rows and the dispatcher use upstream's login (Deps.UpstreamDB: bos_app
// in production). notifications, notification_preferences and
// push_subscriptions are upstream's tables, and fos_app holds no privilege
// on them (W01-SEC-03a), so writing them as fos_app fails.
//
// A demo scope (D1, SEC-10) and an install with FOS_FAKES=webpush get the
// row and the in-app channel only: push is an outbound call to Apple's or
// Google's push service, so it never happens from there (W14-28).
package notify

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/database/sqlc"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/services"
)

// FounderOS's own notification types (W14 §4.5), beside the usage and
// compute ones (fos.budget.*, fos.credits.*, fos.compute.*).
const (
	TypeApprovalRequested = "fos.approval.requested"
	TypeChatReply         = "fos.chat.reply"
	TypeReviewReady       = "fos.studio.review_ready"
)

// Slug is the outbound-client slug the demo guard resolves (W12 §3.2).
const Slug = "webpush"

// Config is upstream's VAPID configuration. scripts/fos/dev.sh maps
// FOS_PWA_PUSH_* (master §8) onto these names, which upstream's own push
// routes read too (config_load.go), so the subscribe route and the sender
// always agree.
type Config struct {
	PublicKey  string
	PrivateKey string
	Contact    string
}

// ConfigFrom reads VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_CONTACT.
func ConfigFrom(getenv func(string) string) Config {
	return Config{
		PublicKey:  strings.TrimSpace(getenv("VAPID_PUBLIC_KEY")),
		PrivateKey: strings.TrimSpace(getenv("VAPID_PRIVATE_KEY")),
		Contact:    strings.TrimSpace(getenv("VAPID_CONTACT")),
	}
}

// Enabled reports whether both keys are set (master §8: unset means off).
func (c Config) Enabled() bool { return c.PublicKey != "" && c.PrivateKey != "" }

// Service is the notifier on Deps.
type Service struct {
	d   *platform.Deps
	cfg Config

	once     sync.Once
	withPush *services.NotificationDispatcher // nil when push is off
	inApp    *services.NotificationDispatcher

	wg sync.WaitGroup
}

type depKey struct{}

// Attach builds the notifier, registers the webpush client slug, and hooks
// it into approvals and the event stream. cfg comes from ConfigFrom.
func Attach(d *platform.Deps, cfg Config) *Service {
	s := &Service{d: d, cfg: cfg}
	d.Provide(depKey{}, s)
	d.Clients.MustRegister(Slug, platform.ClientSpec{
		Real: func() any {
			if !cfg.Enabled() {
				return nil
			}
			return Slug
		},
		Fake: func() any { return Slug + ".fake" },
	})
	d.Approvals.SetHooks(platform.ApprovalHooks{Requested: s.approvalRequested, Settled: s.approvalSettled})
	d.Events.Tap(s.onEvent)
	return s
}

// From returns the attached notifier (nil before Attach).
func From(d *platform.Deps) *Service {
	if d == nil {
		return nil
	}
	v, _ := d.Lookup(depKey{})
	s, _ := v.(*Service)
	return s
}

// PushConfigured reports whether VAPID keys are set on this install.
func (s *Service) PushConfigured() bool { return s != nil && s.cfg.Enabled() }

// pool is upstream's login (see the package comment).
func (s *Service) pool() *pgxpool.Pool { return s.d.UpstreamDB() }

func (s *Service) dispatchers() {
	s.once.Do(func() {
		p := s.pool()
		if p == nil {
			return
		}
		s.inApp = services.NewNotificationDispatcher(p, services.NewSSEBroadcaster())
		s.inApp.SetEmailService(services.NewEmailService())
		if s.cfg.Enabled() {
			s.withPush = services.NewNotificationDispatcher(p, services.NewSSEBroadcaster())
			s.withPush.SetEmailService(services.NewEmailService())
			s.withPush.SetWebPushService(services.NewWebPushService(p, &services.WebPushConfig{
				VAPIDPublicKey: s.cfg.PublicKey, VAPIDPrivateKey: s.cfg.PrivateKey, VAPIDContact: s.cfg.Contact,
			}))
		}
	})
}

// mayPush reports whether ctx's notices may go out as Web Push: keys set,
// and not a demo scope or FOS_FAKES=webpush (the resolver decides, CR10).
func (s *Service) mayPush(ctx context.Context) bool {
	return s.cfg.Enabled() && !s.d.Clients.UseFake(ctx, Slug)
}

// Notify writes one notification per person (in userIDs order), then
// dispatches each. It returns the ids it wrote. ws is the workspace the
// notice belongs to; href is a same-origin path the notice opens.
func (s *Service) Notify(ctx context.Context, ws uuid.UUID, userIDs []string, typ, title, body, href string) ([]string, error) {
	return s.NotifyAs(ctx, ws, userIDs, typ, title, body, href, Sender{})
}

// Sender names who a notice is from, beyond FounderOS itself. A notice from
// an agent (a chat reply) carries the agent's id in its metadata as
// agent_id, so the notifications inbox can show that agent's avatar
// (W05-15, L-W05-3). The zero value adds nothing.
type Sender struct {
	AgentID *uuid.UUID
}

// metadata is a notice's metadata: href and source always, agent_id when
// the sender is an agent.
func (from Sender) metadata(href string) map[string]any {
	m := map[string]any{"href": href, "source": "founderos"}
	if from.AgentID != nil && *from.AgentID != uuid.Nil {
		m["agent_id"] = from.AgentID.String()
	}
	return m
}

// NotifyAs is Notify with the sender named in each row's metadata.
func (s *Service) NotifyAs(ctx context.Context, ws uuid.UUID, userIDs []string, typ, title, body, href string, from Sender) ([]string, error) {
	p := s.pool()
	if p == nil {
		return nil, nil
	}
	q := sqlc.New(p)
	meta, _ := json.Marshal(from.metadata(href))
	prio := "high"
	var ids []string
	var made []services.Notification
	for _, u := range userIDs {
		b := body
		row, err := q.CreateNotification(ctx, sqlc.CreateNotificationParams{UserID: u, WorkspaceID: pgtype.UUID{Bytes: ws, Valid: true},
			Type: typ, Title: title, Body: &b, Priority: &prio, Metadata: meta})
		if err != nil {
			s.dispatch(ctx, made)
			return ids, err
		}
		id := uuid.UUID(row.ID.Bytes)
		ids = append(ids, id.String())
		w := ws
		made = append(made, services.Notification{ID: id, UserID: u, WorkspaceID: &w, Type: typ, Title: title, Body: body,
			Priority: prio, Metadata: from.metadata(href)})
	}
	s.dispatch(ctx, made)
	return ids, nil
}

// dispatch hands the rows to upstream's dispatcher in the background (a
// push service can be slow; the caller has already stored the rows).
func (s *Service) dispatch(ctx context.Context, ns []services.Notification) {
	if len(ns) == 0 {
		return
	}
	s.dispatchers()
	disp := s.inApp
	if s.mayPush(ctx) && s.withPush != nil {
		disp = s.withPush
	}
	if disp == nil {
		return
	}
	bg := context.WithoutCancel(ctx)
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		for i := range ns {
			dctx, cancel := context.WithTimeout(bg, 30*time.Second)
			_ = disp.Dispatch(dctx, &ns[i])
			cancel()
		}
	}()
}

// Wait blocks until every dispatch started so far has finished (tests,
// shutdown).
func (s *Service) Wait() { s.wg.Wait() }

// MarkRead marks notification ids read for whoever owns them (approval
// notices cleared on settle).
func (s *Service) MarkRead(ctx context.Context, ids []uuid.UUID) error {
	p := s.pool()
	if p == nil || len(ids) == 0 {
		return nil
	}
	_, err := p.Exec(ctx, `UPDATE notifications SET is_read = true, read_at = coalesce(read_at, now()), updated_at = now()
		WHERE id = ANY($1) AND is_read = false`, ids)
	return err
}

// CostLine is the approval cost sentence (W14 §4.3, master rule 6): "About
// $0.42", or "Cost not given" when the estimate is null.
func CostLine(estimateCents *float64) string {
	if estimateCents == nil {
		return "Cost not given"
	}
	return "About " + platform.Money(*estimateCents)
}
