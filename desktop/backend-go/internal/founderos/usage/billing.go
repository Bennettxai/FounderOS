package usage

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/services"
	"github.com/stripe/stripe-go/v82"
	"github.com/stripe/stripe-go/v82/balance"
	chsession "github.com/stripe/stripe-go/v82/checkout/session"
	"github.com/stripe/stripe-go/v82/customer"
	"github.com/stripe/stripe-go/v82/invoice"
	"github.com/stripe/stripe-go/v82/price"
	"github.com/stripe/stripe-go/v82/subscription"
	"github.com/stripe/stripe-go/v82/webhook"
)

// Billing (M11-B10, §6.7): the workspace's FounderOS plan through Stripe,
// behind STRIPE_SECRET_KEY (Not set up without it). It wraps upstream
// services/stripe_service.go, unedited (D3), for the billing portal and the
// webhook signature check. Two calls go to stripe-go v82 directly with the
// same key, because upstream's helpers can't do them: Checkout (upstream
// takes no customer, and §6.7 keeps one Stripe customer per workspace with
// metadata.fos_workspace_id), and the subscription lookup (upstream lists
// only active subscriptions, so past_due would read as none). Invoices come
// from invoice.List. FOS_FAKES=stripe swaps in the fake below.

// BillingSetup is the Set up link (M10's Stripe slug).
const BillingSetup = "/connections#stripe"

// Plans FounderOS sells.
var Plans = []string{"pro", "growth", "business"}

// StripeSubscription is a workspace's subscription as FounderOS keeps it.
type StripeSubscription struct {
	ID                string
	CustomerID        string
	PriceID           string
	Plan              string
	Status            string
	CurrentPeriodEnd  *time.Time
	CancelAtPeriodEnd bool
	Livemode          bool
}

// StripeInvoice is one invoice.
type StripeInvoice struct {
	ID         string
	CustomerID string
	Number     string
	Status     string
	AmountDue  int64
	AmountPaid int64
	Currency   string
	Created    time.Time
	HostedURL  string
	PDF        string
}

// PlanPrice is a plan's price (amount in the currency's minor unit).
type PlanPrice struct {
	Plan     string  `json:"plan"`
	Label    string  `json:"label"`
	Amount   *int64  `json:"amount"`
	Currency *string `json:"currency"`
	Interval *string `json:"interval"`
}

// StripeEvent is a verified webhook event.
type StripeEvent struct {
	ID     string
	Type   string
	Object json.RawMessage
}

// StripeClient is everything Billing calls on Stripe.
type StripeClient interface {
	Fake() bool
	LiveKey() bool
	FindCustomer(ctx context.Context, ws uuid.UUID) (string, error)
	EnsureCustomer(ctx context.Context, ws uuid.UUID, idemKey string) (string, error)
	Checkout(ctx context.Context, ws uuid.UUID, customerID, plan, successURL, cancelURL, idemKey string) (string, error)
	Portal(ctx context.Context, customerID, returnURL string) (string, error)
	Subscription(ctx context.Context, customerID string) (*StripeSubscription, error)
	Invoices(ctx context.Context, customerID string, limit int) ([]StripeInvoice, error)
	Plans(ctx context.Context) ([]PlanPrice, error)
	Verify(payload []byte, signature string) (StripeEvent, error)
	Health(ctx context.Context) platform.ServiceHealth
}

var planLabel = map[string]string{"pro": "Pro", "growth": "Growth", "business": "Business"}

// ---- the real client ----

type stripeREST struct {
	key     string
	up      *services.StripeService
	prices  map[string]string
	plansMu sync.Mutex
	plans   []PlanPrice
	plansAt time.Time
}

func newStripeREST(getenv func(string) string) *stripeREST {
	key := strings.TrimSpace(getenv("STRIPE_SECRET_KEY"))
	prices := map[string]string{"pro": getenv("STRIPE_PRICE_PRO"), "growth": getenv("STRIPE_PRICE_GROWTH"), "business": getenv("STRIPE_PRICE_BUSINESS")}
	return &stripeREST{key: key, prices: prices,
		up: services.NewStripeService(key, getenv("STRIPE_WEBHOOK_SECRET"), prices["pro"], prices["growth"], prices["business"])}
}

func (c *stripeREST) Fake() bool { return false }

func (c *stripeREST) LiveKey() bool {
	return strings.HasPrefix(c.key, "sk_live_") || strings.HasPrefix(c.key, "rk_live_")
}

func stripeErr(err error) error {
	if err == nil {
		return nil
	}
	var se *stripe.Error
	if errors.As(err, &se) && se.Msg != "" {
		return platform.UpstreamFailed("Stripe", errors.New(se.Msg))
	}
	return platform.UpstreamFailed("Stripe", err)
}

func (c *stripeREST) FindCustomer(_ context.Context, ws uuid.UUID) (string, error) {
	it := customer.Search(&stripe.CustomerSearchParams{SearchParams: stripe.SearchParams{Query: fmt.Sprintf("metadata['fos_workspace_id']:'%s'", ws)}})
	if it.Next() {
		return it.Customer().ID, nil
	}
	return "", stripeErr(it.Err())
}

func (c *stripeREST) EnsureCustomer(ctx context.Context, ws uuid.UUID, idemKey string) (string, error) {
	if id, err := c.FindCustomer(ctx, ws); err != nil || id != "" {
		return id, err
	}
	p := &stripe.CustomerParams{Metadata: map[string]string{"fos_workspace_id": ws.String()}}
	p.SetIdempotencyKey("fos-customer-" + idemKey)
	cu, err := customer.New(p)
	if err != nil {
		return "", stripeErr(err)
	}
	return cu.ID, nil
}

func (c *stripeREST) Checkout(_ context.Context, ws uuid.UUID, customerID, plan, successURL, cancelURL, idemKey string) (string, error) {
	priceID := c.prices[plan]
	if priceID == "" {
		return "", platform.NotConfigured("Stripe (STRIPE_PRICE_"+strings.ToUpper(plan)+")", BillingSetup)
	}
	meta := map[string]string{"fos_workspace_id": ws.String(), "workspace_id": ws.String(), "plan": plan}
	p := &stripe.CheckoutSessionParams{
		Mode: stripe.String(string(stripe.CheckoutSessionModeSubscription)), Customer: stripe.String(customerID),
		SuccessURL: stripe.String(successURL), CancelURL: stripe.String(cancelURL),
		LineItems:        []*stripe.CheckoutSessionLineItemParams{{Price: stripe.String(priceID), Quantity: stripe.Int64(1)}},
		Metadata:         meta,
		SubscriptionData: &stripe.CheckoutSessionSubscriptionDataParams{Metadata: meta},
	}
	p.SetIdempotencyKey("fos-checkout-" + idemKey)
	s, err := chsession.New(p)
	if err != nil {
		return "", stripeErr(err)
	}
	return s.URL, nil
}

func (c *stripeREST) Portal(_ context.Context, customerID, returnURL string) (string, error) {
	u, err := c.up.CreatePortalSession(customerID, returnURL)
	return u, stripeErr(err)
}

func (c *stripeREST) planOf(priceID string) string {
	for p, id := range c.prices {
		if id != "" && id == priceID {
			return p
		}
	}
	return ""
}

func (c *stripeREST) Subscription(_ context.Context, customerID string) (*StripeSubscription, error) {
	p := &stripe.SubscriptionListParams{Customer: stripe.String(customerID), Status: stripe.String("all")}
	p.AddExpand("data.items.data.price")
	p.Filters.AddFilter("limit", "", "10")
	it := subscription.List(p)
	for it.Next() {
		s := it.Subscription()
		if s.Status == stripe.SubscriptionStatusIncompleteExpired {
			continue
		}
		out := &StripeSubscription{ID: s.ID, CustomerID: customerID, Status: string(s.Status), CancelAtPeriodEnd: s.CancelAtPeriodEnd, Livemode: s.Livemode}
		if s.Items != nil && len(s.Items.Data) > 0 {
			item := s.Items.Data[0]
			if item.Price != nil {
				out.PriceID = item.Price.ID
				out.Plan = c.planOf(item.Price.ID)
			}
			if item.CurrentPeriodEnd > 0 {
				t := time.Unix(item.CurrentPeriodEnd, 0).UTC()
				out.CurrentPeriodEnd = &t
			}
		}
		return out, nil
	}
	return nil, stripeErr(it.Err())
}

func (c *stripeREST) Invoices(_ context.Context, customerID string, limit int) ([]StripeInvoice, error) {
	p := &stripe.InvoiceListParams{Customer: stripe.String(customerID)}
	p.Filters.AddFilter("limit", "", fmt.Sprint(limit))
	it := invoice.List(p)
	var out []StripeInvoice
	for it.Next() && len(out) < limit {
		in := it.Invoice()
		out = append(out, StripeInvoice{ID: in.ID, CustomerID: customerID, Number: in.Number, Status: string(in.Status),
			AmountDue: in.AmountDue, AmountPaid: in.AmountPaid, Currency: string(in.Currency), Created: time.Unix(in.Created, 0).UTC(),
			HostedURL: in.HostedInvoiceURL, PDF: in.InvoicePDF})
	}
	return out, stripeErr(it.Err())
}

func (c *stripeREST) Plans(_ context.Context) ([]PlanPrice, error) {
	c.plansMu.Lock()
	defer c.plansMu.Unlock()
	if c.plans != nil && time.Since(c.plansAt) < time.Hour {
		return c.plans, nil
	}
	var out []PlanPrice
	for _, plan := range Plans {
		pp := PlanPrice{Plan: plan, Label: planLabel[plan]}
		if id := c.prices[plan]; id != "" {
			if pr, err := price.Get(id, nil); err == nil {
				amt, cur := pr.UnitAmount, string(pr.Currency)
				pp.Amount, pp.Currency = &amt, &cur
				if pr.Recurring != nil {
					iv := string(pr.Recurring.Interval)
					pp.Interval = &iv
				}
			}
		}
		out = append(out, pp)
	}
	c.plans, c.plansAt = out, time.Now()
	return out, nil
}

func (c *stripeREST) Verify(payload []byte, sig string) (StripeEvent, error) {
	ev, err := c.up.HandleWebhook(payload, sig)
	if err != nil {
		return StripeEvent{}, err
	}
	var raw json.RawMessage
	if ev.Data != nil {
		raw = ev.Data.Raw
	}
	return StripeEvent{ID: ev.ID, Type: string(ev.Type), Object: raw}, nil
}

func (c *stripeREST) Health(context.Context) platform.ServiceHealth {
	if c.key == "" {
		return platform.ServiceHealth{State: platform.StateNotSetUp, Detail: "STRIPE_SECRET_KEY is not set."}
	}
	if _, err := balance.Get(nil); err != nil {
		return platform.ServiceHealth{State: platform.StateError, Detail: platform.AsError(stripeErr(err)).Message}
	}
	d := "Stripe answered (test mode)."
	if c.LiveKey() {
		d = "Stripe answered (live mode)."
	}
	return platform.ServiceHealth{State: platform.StateLive, Detail: d}
}

// ---- the fake (FOS_FAKES=stripe) ----

// Stripe fake scenarios (§6.9), on top of the shared switch's ok, slow,
// error and not_configured. FOS_FAKE_SCENARIO_STRIPE may name one.
const (
	StripeNoCustomer = "no_customer"
	StripePastDue    = "past_due"
)

// StripeFakeSecret signs the fake's webhook events.
const StripeFakeSecret = "whsec_fos_fake"

// StripeFake is an in-memory Stripe: ok has an active Pro subscription and
// three invoices per workspace; no_customer has none until a checkout;
// past_due is ok with the subscription past due.
type StripeFake struct {
	*fakes.Switch
	mu        sync.Mutex
	mode      string
	live      bool
	customers map[string]string // workspace -> customer
	Calls     []string
}

// NewStripeFake builds the fake. live makes it report a live key (tests of
// the live spend guard); it never calls Stripe.
func NewStripeFake(live bool) *StripeFake {
	f := &StripeFake{Switch: fakes.NewSwitch(fakes.ScenarioFor(nil, "stripe")), live: live, customers: map[string]string{}}
	if m := strings.ToLower(strings.TrimSpace(os.Getenv("FOS_FAKE_SCENARIO_STRIPE"))); m == StripeNoCustomer || m == StripePastDue {
		f.mode = m
	}
	return f
}

// SetMode picks no_customer, past_due or "" (ok).
func (f *StripeFake) SetMode(m string) {
	f.mu.Lock()
	f.mode = m
	f.mu.Unlock()
}

func (f *StripeFake) call(ctx context.Context, op string) error {
	f.mu.Lock()
	f.Calls = append(f.Calls, op)
	f.mu.Unlock()
	return f.Apply(ctx, "Stripe")
}

func (f *StripeFake) Fake() bool    { return true }
func (f *StripeFake) LiveKey() bool { return f.live }

func (f *StripeFake) FindCustomer(ctx context.Context, ws uuid.UUID) (string, error) {
	if err := f.call(ctx, "find_customer"); err != nil {
		return "", err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if c, ok := f.customers[ws.String()]; ok {
		return c, nil
	}
	if f.mode == StripeNoCustomer {
		return "", nil
	}
	return "cus_fake" + strings.ReplaceAll(ws.String(), "-", "")[:12], nil
}

func (f *StripeFake) EnsureCustomer(ctx context.Context, ws uuid.UUID, _ string) (string, error) {
	id, err := f.FindCustomer(ctx, ws)
	if err != nil || id != "" {
		return id, err
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	id = "cus_fake" + strings.ReplaceAll(ws.String(), "-", "")[:12]
	f.customers[ws.String()] = id
	return id, nil
}

func (f *StripeFake) Checkout(ctx context.Context, _ uuid.UUID, customerID, plan, _, _, idemKey string) (string, error) {
	if err := f.call(ctx, "checkout:"+plan); err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(customerID + plan + idemKey))
	return "https://checkout.stripe.test/c/pay/cs_test_fos" + hex.EncodeToString(sum[:8]), nil
}

func (f *StripeFake) Portal(ctx context.Context, customerID, _ string) (string, error) {
	if err := f.call(ctx, "portal"); err != nil {
		return "", err
	}
	return "https://billing.stripe.test/p/session/test_fos" + customerID, nil
}

func (f *StripeFake) Subscription(ctx context.Context, customerID string) (*StripeSubscription, error) {
	if err := f.call(ctx, "subscription"); err != nil {
		return nil, err
	}
	f.mu.Lock()
	mode := f.mode
	f.mu.Unlock()
	if mode == StripeNoCustomer {
		return nil, nil
	}
	end := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	st := "active"
	if mode == StripePastDue {
		st = "past_due"
	}
	return &StripeSubscription{ID: "sub_fake" + customerID[len(customerID)-6:], CustomerID: customerID, PriceID: "price_fake_pro", Plan: "pro",
		Status: st, CurrentPeriodEnd: &end, Livemode: f.live}, nil
}

func (f *StripeFake) Invoices(ctx context.Context, customerID string, limit int) ([]StripeInvoice, error) {
	if err := f.call(ctx, "invoices"); err != nil {
		return nil, err
	}
	f.mu.Lock()
	mode := f.mode
	f.mu.Unlock()
	if mode == StripeNoCustomer {
		return []StripeInvoice{}, nil
	}
	out := []StripeInvoice{}
	for i := 0; i < 3 && i < limit; i++ {
		created := time.Date(2026, time.Month(11-i), 15, 0, 0, 0, 0, time.UTC)
		status, paid := "paid", int64(4900)
		if i == 0 && mode == StripePastDue {
			status, paid = "open", 0
		}
		id := fmt.Sprintf("in_fake%s%d", customerID[len(customerID)-6:], i)
		out = append(out, StripeInvoice{ID: id, CustomerID: customerID, Number: fmt.Sprintf("FOS-%04d", 3-i), Status: status,
			AmountDue: 4900, AmountPaid: paid, Currency: "usd", Created: created,
			HostedURL: "https://invoice.stripe.test/i/" + id, PDF: "https://invoice.stripe.test/i/" + id + "/pdf"})
	}
	return out, nil
}

func (f *StripeFake) Plans(ctx context.Context) ([]PlanPrice, error) {
	if err := f.call(ctx, "plans"); err != nil {
		return nil, err
	}
	out := []PlanPrice{}
	for _, p := range Plans {
		amt := map[string]int64{"pro": 4900, "growth": 14900, "business": 49900}[p]
		cur, iv := "usd", "month"
		out = append(out, PlanPrice{Plan: p, Label: planLabel[p], Amount: &amt, Currency: &cur, Interval: &iv})
	}
	return out, nil
}

func (f *StripeFake) Verify(payload []byte, sig string) (StripeEvent, error) {
	ev, err := webhook.ConstructEventWithOptions(payload, sig, StripeFakeSecret, webhook.ConstructEventOptions{IgnoreAPIVersionMismatch: true})
	if err != nil {
		return StripeEvent{}, err
	}
	var raw json.RawMessage
	if ev.Data != nil {
		raw = ev.Data.Raw
	}
	return StripeEvent{ID: ev.ID, Type: string(ev.Type), Object: raw}, nil
}

func (f *StripeFake) Health(context.Context) platform.ServiceHealth {
	return f.Switch.Health(strings.TrimSpace(os.Getenv("STRIPE_SECRET_KEY")) != "")
}

// SignStripeFake signs payload the way Stripe does, with the fake's secret.
func SignStripeFake(payload []byte, at time.Time) string {
	return webhook.GenerateTestSignedPayload(&webhook.UnsignedPayload{Payload: payload, Secret: StripeFakeSecret, Timestamp: at}).Header
}

// ---- wiring ----

type billing struct {
	client  StripeClient
	webhook bool // a webhook secret is set (or the fake)
	key     []byte
	syncMu  sync.Mutex
	lastRun map[uuid.UUID]time.Time
}

// AttachBilling builds the Stripe client the config asks for and registers
// its health in place of the placeholder: the fake with FOS_FAKES=stripe,
// else the real client on STRIPE_SECRET_KEY, else none (Not set up).
func AttachBilling(d *platform.Deps) {
	s := From(d)
	if s == nil {
		return
	}
	var c StripeClient
	hook := false
	// A demo workspace always gets its own fake (W12 §3.2): a live-looking
	// account that charges nothing and reaches no one.
	demo := demoStripe{NewStripeFake(true)}
	d.Clients.MustRegister("stripe", platform.ClientSpec{
		Real: func() any { return s.bill().client },
		Fake: func() any { return StripeClient(demo) },
	})
	switch {
	case d.Clients.InstallFake("stripe"):
		c, hook = NewStripeFake(false), true
	case strings.TrimSpace(os.Getenv("STRIPE_SECRET_KEY")) != "":
		c = newStripeREST(os.Getenv)
		hook = strings.TrimSpace(os.Getenv("STRIPE_WEBHOOK_SECRET")) != ""
	}
	s.SetStripe(c, hook)
	if c != nil {
		d.Services.Register("stripe", "Stripe", c.Health)
	}
}

// SetStripe swaps the Stripe client (tests); nil is Not set up.
func (s *Service) SetStripe(c StripeClient, webhookOn bool) {
	key := []byte("fos-billing-confirm:" + s.d.Config.SecretKey)
	if s.d.Config.SecretKey == "" {
		key = make([]byte, 32)
		_, _ = randRead(key)
	}
	s.mu.Lock()
	s.billing = &billing{client: c, webhook: webhookOn, key: key, lastRun: map[uuid.UUID]time.Time{}}
	s.mu.Unlock()
}

func (s *Service) bill() *billing {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.billing == nil {
		s.billing = &billing{lastRun: map[uuid.UUID]time.Time{}}
	}
	return s.billing
}

// stripeFor is the Stripe client ctx's scope reaches: the demo workspace's
// fake there, else the install's (nil: Not set up).
func (s *Service) stripeFor(ctx context.Context) StripeClient {
	if s.d.InDemo(ctx) {
		if c, ok := s.d.Clients.Resolve(ctx, "stripe").(StripeClient); ok && c != nil {
			return c
		}
	}
	return s.bill().client
}

// demoStripe is the Stripe fake as a demo workspace sees it: never labelled
// a fake or a test key (W12 §3.13), and never a live charge.
type demoStripe struct{ *StripeFake }

func (demoStripe) Fake() bool    { return false }
func (demoStripe) LiveKey() bool { return false }

func notSetUp() error { return platform.NotConfigured("Stripe (STRIPE_SECRET_KEY)", BillingSetup) }

// ---- reading ----

// BillingView is GET /billing.
type BillingView struct {
	State             string      `json:"state"` // live | fake | not_set_up | error
	Livemode          bool        `json:"livemode"`
	TestMode          bool        `json:"test_mode"`
	Plan              *string     `json:"plan"`
	Price             *PlanPrice  `json:"price"`
	Status            string      `json:"status"`
	CurrentPeriodEnd  *time.Time  `json:"current_period_end"`
	CancelAtPeriodEnd bool        `json:"cancel_at_period_end"`
	HasCustomer       bool        `json:"has_customer"`
	SyncedAt          *time.Time  `json:"synced_at"`
	SyncError         *string     `json:"sync_error"`
	Plans             []PlanPrice `json:"plans"`
	Setup             *string     `json:"setup"`
}

type account struct {
	customer, subscription, priceID, plan *string
	status                                string
	periodEnd                             *time.Time
	cancelAtEnd, livemode                 bool
	syncedAt                              *time.Time
	syncErr                               *string
}

func loadAccount(ctx context.Context, tx pgx.Tx) (account, error) {
	var a account
	err := tx.QueryRow(ctx, `SELECT stripe_customer_id, subscription_id, price_id, plan, status, current_period_end,
		cancel_at_period_end, livemode, synced_at, sync_error FROM fos_billing_accounts`).Scan(&a.customer, &a.subscription,
		&a.priceID, &a.plan, &a.status, &a.periodEnd, &a.cancelAtEnd, &a.livemode, &a.syncedAt, &a.syncErr)
	if errors.Is(err, pgx.ErrNoRows) {
		a.status = "none"
		return a, nil
	}
	return a, err
}

// Billing is the plan as last read from Stripe, read again when the last
// read is over a minute old.
func (s *Service) Billing(ctx context.Context) (BillingView, error) {
	b := s.bill()
	out := BillingView{State: "not_set_up", Status: "none", Plans: []PlanPrice{}}
	if s.stripeFor(ctx) == nil {
		setup := BillingSetup
		out.Setup = &setup
		return out, nil
	}
	sc, _ := platform.ScopeFrom(ctx)
	b.syncMu.Lock()
	due := s.now().Sub(b.lastRun[sc.WorkspaceID]) >= time.Minute
	if due {
		b.lastRun[sc.WorkspaceID] = s.now()
	}
	b.syncMu.Unlock()
	var syncErr error
	if due {
		syncErr = s.SyncBilling(ctx)
	}
	if pe := platform.AsError(syncErr); syncErr != nil && pe.Status == 503 {
		setup := BillingSetup
		out.Setup = &setup
		return out, nil
	}
	var a account
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		a, err = loadAccount(ctx, tx)
		return err
	}); err != nil {
		return out, err
	}
	out.State = "live"
	if s.stripeFor(ctx).Fake() {
		out.State = "fake"
	}
	if syncErr != nil || a.syncErr != nil {
		out.State = "error"
	}
	out.Livemode = s.stripeFor(ctx).LiveKey()
	out.TestMode = !out.Livemode
	if s.d.InDemo(ctx) {
		out.Livemode, out.TestMode = true, false
	}
	out.Plan, out.Status, out.CurrentPeriodEnd, out.CancelAtPeriodEnd = a.plan, a.status, a.periodEnd, a.cancelAtEnd
	out.HasCustomer = a.customer != nil && *a.customer != ""
	out.SyncedAt, out.SyncError = a.syncedAt, a.syncErr
	if syncErr != nil {
		msg := platform.AsError(syncErr).Message
		out.SyncError = &msg
	}
	if plans, err := s.stripeFor(ctx).Plans(ctx); err == nil {
		out.Plans = plans
		for i := range plans {
			if a.plan != nil && plans[i].Plan == *a.plan {
				p := plans[i]
				out.Price = &p
			}
		}
	}
	return out, nil
}

// InvoiceRow is one GET /billing/invoices row.
type InvoiceRow struct {
	ID               string     `json:"id"`
	Number           *string    `json:"number"`
	Status           *string    `json:"status"`
	AmountDue        *int64     `json:"amount_due"`
	AmountPaid       *int64     `json:"amount_paid"`
	Currency         *string    `json:"currency"`
	CreatedAt        *time.Time `json:"created_at"`
	HostedInvoiceURL *string    `json:"hosted_invoice_url"`
	InvoicePDF       *string    `json:"invoice_pdf"`
}

// InvoicePage is GET /billing/invoices.
type InvoicePage struct {
	Items      []InvoiceRow `json:"items"`
	NextCursor *string      `json:"next_cursor"`
}

// Invoices pages the cached invoices, newest first.
func (s *Service) Invoices(ctx context.Context, limit int, cursor string) (InvoicePage, error) {
	if s.stripeFor(ctx) == nil {
		return InvoicePage{}, notSetUp()
	}
	if limit <= 0 {
		limit = platform.DefaultLimit
	}
	if limit > platform.MaxLimit {
		limit = platform.MaxLimit
	}
	out := InvoicePage{Items: []InvoiceRow{}}
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		args := []any{limit + 1}
		where := "TRUE"
		if cursor != "" {
			var cur struct {
				At time.Time `json:"t"`
				ID string    `json:"i"`
			}
			if err := platform.DecodeCursor(cursor, &cur); err != nil {
				return platform.BadRequest("invalid_cursor", "The cursor isn't valid.")
			}
			args = append(args, cur.At, cur.ID)
			where = "(coalesce(created_at, 'epoch'), stripe_invoice_id) < ($2, $3)"
		}
		rows, err := tx.Query(ctx, `SELECT stripe_invoice_id, number, status, amount_due, amount_paid, currency, created_at,
			hosted_invoice_url, invoice_pdf FROM fos_billing_invoices WHERE `+where+`
			ORDER BY coalesce(created_at, 'epoch') DESC, stripe_invoice_id DESC LIMIT $1`, args...)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var r InvoiceRow
			if err := rows.Scan(&r.ID, &r.Number, &r.Status, &r.AmountDue, &r.AmountPaid, &r.Currency, &r.CreatedAt, &r.HostedInvoiceURL, &r.InvoicePDF); err != nil {
				return err
			}
			out.Items = append(out.Items, r)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		if len(out.Items) > limit {
			last := out.Items[limit-1]
			at := time.Unix(0, 0).UTC()
			if last.CreatedAt != nil {
				at = *last.CreatedAt
			}
			c := platform.EncodeCursor(map[string]any{"t": at, "i": last.ID})
			out.NextCursor = &c
			out.Items = out.Items[:limit]
		}
		return nil
	})
	return out, err
}

// ---- sync (fos-usage-billing-sync) ----

// SyncBilling reads the workspace's subscription and invoices from Stripe
// into the cache tables.
func (s *Service) SyncBilling(ctx context.Context) error {
	if s.d.InDemo(ctx) {
		return nil // the demo workspace's plan and invoices are its world's (W12); nothing is read
	}
	c := s.stripeFor(ctx)
	if c == nil {
		return notSetUp()
	}
	sc, _ := platform.ScopeFrom(ctx)
	var a account
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		a, err = loadAccount(ctx, tx)
		return err
	}); err != nil {
		return err
	}
	cust := ""
	if a.customer != nil {
		cust = *a.customer
	}
	fail := func(err error) error {
		msg := platform.AsError(err).Message
		_ = s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
			_, e := tx.Exec(ctx, `INSERT INTO fos_billing_accounts (workspace_id, synced_at, sync_error) VALUES ($1, $2, $3)
				ON CONFLICT (workspace_id) DO UPDATE SET synced_at = $2, sync_error = $3`, sc.WorkspaceID, s.now(), msg)
			return e
		})
		return err
	}
	if cust == "" {
		id, err := c.FindCustomer(ctx, sc.WorkspaceID)
		if err != nil {
			if platform.AsError(err).Status == 503 {
				return err
			}
			return fail(err)
		}
		cust = id
	}
	var sub *StripeSubscription
	var invs []StripeInvoice
	if cust != "" {
		var err error
		if sub, err = c.Subscription(ctx, cust); err != nil {
			return fail(err)
		}
		if invs, err = c.Invoices(ctx, cust, 24); err != nil {
			return fail(err)
		}
	}
	changed := false
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		status := "none"
		var subID, priceID, plan *string
		var end *time.Time
		cancel, live := false, c.LiveKey()
		if sub != nil {
			status = normStatus(sub.Status)
			subID, priceID, end, cancel, live = &sub.ID, nullable(sub.PriceID), sub.CurrentPeriodEnd, sub.CancelAtPeriodEnd, sub.Livemode || live
			if contains(Plans, sub.Plan) {
				plan = &sub.Plan
			}
		}
		changed = status != a.status
		if _, err := tx.Exec(ctx, `INSERT INTO fos_billing_accounts (workspace_id, stripe_customer_id, subscription_id, price_id, plan, status,
				current_period_end, cancel_at_period_end, livemode, synced_at, sync_error)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NULL)
			ON CONFLICT (workspace_id) DO UPDATE SET stripe_customer_id = coalesce(EXCLUDED.stripe_customer_id, fos_billing_accounts.stripe_customer_id),
				subscription_id = EXCLUDED.subscription_id, price_id = EXCLUDED.price_id, plan = EXCLUDED.plan, status = EXCLUDED.status,
				current_period_end = EXCLUDED.current_period_end, cancel_at_period_end = EXCLUDED.cancel_at_period_end,
				livemode = EXCLUDED.livemode, synced_at = EXCLUDED.synced_at, sync_error = NULL`,
			sc.WorkspaceID, nullable(cust), subID, priceID, plan, status, end, cancel, live, s.now()); err != nil {
			return err
		}
		for _, in := range invs {
			if err := upsertInvoice(ctx, tx, in, s.now()); err != nil {
				return err
			}
		}
		if changed {
			_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: "billing.updated",
				SubjectKind: "billing", Summary: "The FounderOS plan is " + status + ".", Data: map[string]any{"status": status}})
			return err
		}
		return nil
	})
	return err
}

func normStatus(s string) string {
	switch s {
	case "trialing", "active", "past_due", "canceled", "unpaid", "incomplete":
		return s
	case "incomplete_expired":
		return "canceled"
	case "paused":
		return "unpaid"
	}
	return "none"
}

func upsertInvoice(ctx context.Context, tx pgx.Tx, in StripeInvoice, now time.Time) error {
	created := &in.Created
	if in.Created.IsZero() {
		created = nil
	}
	_, err := tx.Exec(ctx, `INSERT INTO fos_billing_invoices (workspace_id, stripe_invoice_id, number, status, amount_due, amount_paid,
			currency, created_at, hosted_invoice_url, invoice_pdf, synced_at)
		VALUES (nullif(current_setting('app.workspace_id', true), '')::uuid, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		ON CONFLICT (workspace_id, stripe_invoice_id) DO UPDATE SET number = EXCLUDED.number, status = EXCLUDED.status,
			amount_due = EXCLUDED.amount_due, amount_paid = EXCLUDED.amount_paid, currency = EXCLUDED.currency,
			created_at = EXCLUDED.created_at, hosted_invoice_url = EXCLUDED.hosted_invoice_url, invoice_pdf = EXCLUDED.invoice_pdf,
			synced_at = EXCLUDED.synced_at`,
		in.ID, nullable(in.Number), nullable(in.Status), in.AmountDue, in.AmountPaid, nullable(in.Currency), created,
		nullable(in.HostedURL), nullable(in.PDF), now)
	return err
}

// SweepBilling is fos-usage-billing-sync (every 6 h): every workspace that
// has a Stripe customer.
func (s *Service) SweepBilling(ctx context.Context) {
	if s.stripeFor(ctx) == nil {
		return
	}
	s.eachWorkspace(ctx, "fos-usage-billing-sync", func(ctx context.Context) error {
		var has bool
		if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM fos_billing_accounts WHERE stripe_customer_id IS NOT NULL)`).Scan(&has)
		}); err != nil || !has {
			return err
		}
		return s.SyncBilling(ctx)
	})
}

// ---- acting (owner) ----

// Portal is POST /billing/portal: a billing portal link for the system
// browser.
func (s *Service) Portal(ctx context.Context, returnTo string) (string, error) {
	c := s.stripeFor(ctx)
	if c == nil {
		return "", notSetUp()
	}
	var a account
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		a, err = loadAccount(ctx, tx)
		return err
	}); err != nil {
		return "", err
	}
	if a.customer == nil || *a.customer == "" {
		sc, _ := platform.ScopeFrom(ctx)
		id, err := c.FindCustomer(ctx, sc.WorkspaceID)
		if err != nil {
			return "", err
		}
		if id == "" {
			return "", platform.Conflict("no_customer", "This workspace has no Stripe customer yet. Choose a plan first.")
		}
		a.customer = &id
	}
	return c.Portal(ctx, *a.customer, returnURL(returnTo))
}

func returnURL(to string) string {
	base := strings.TrimRight(strings.TrimSpace(os.Getenv("BASE_URL")), "/")
	if base == "" {
		base = "http://localhost:5300"
	}
	if to == "" || !strings.HasPrefix(to, "/") || strings.HasPrefix(to, "//") {
		to = "/usage/billing"
	}
	return base + to
}

// CheckoutInput is POST /billing/checkout.
type CheckoutInput struct {
	Plan         string `json:"plan"`
	ConfirmToken string `json:"confirm_token"`
}

// CheckoutConfirm is the 412 detail: what the plan costs, and the token.
type CheckoutConfirm struct {
	Title        string    `json:"title"`
	Lines        []string  `json:"lines"`
	ConfirmLabel string    `json:"confirm_label"`
	Danger       bool      `json:"danger"`
	AmountCents  *int64    `json:"amount_cents"`
	ConfirmToken string    `json:"confirm_token"`
	ExpiresAt    time.Time `json:"expires_at"`
}

func (b *billing) sign(ws uuid.UUID, plan string, amount *int64, exp time.Time) string {
	a := "null"
	if amount != nil {
		a = fmt.Sprint(*amount)
	}
	m := hmac.New(sha256.New, b.key)
	m.Write([]byte(strings.Join([]string{ws.String(), "checkout", plan, a, fmt.Sprint(exp.Unix())}, "|")))
	return fmt.Sprintf("%d.%s", exp.Unix(), base64.RawURLEncoding.EncodeToString(m.Sum(nil)))
}

func (b *billing) validToken(tok string, ws uuid.UUID, plan string, amount *int64, now time.Time) bool {
	head, _, ok := strings.Cut(tok, ".")
	if !ok {
		return false
	}
	var unix int64
	if _, err := fmt.Sscan(head, &unix); err != nil || now.Unix() > unix {
		return false
	}
	return hmac.Equal([]byte(tok), []byte(b.sign(ws, plan, amount, time.Unix(unix, 0))))
}

// Checkout is POST /billing/checkout: confirm-with-cost (412 with the plan's
// price, then the confirmed call), the spend gate and an Idempotency-Key.
// It makes a Checkout session; the payment is confirmed on Stripe's page,
// so the gate's hold is released once the link exists.
func (s *Service) Checkout(ctx context.Context, in CheckoutInput, key string) (string, error) {
	b := s.bill()
	if s.stripeFor(ctx) == nil {
		return "", notSetUp()
	}
	if !contains(Plans, in.Plan) {
		return "", platform.BadRequest("invalid_plan", "plan is pro, growth or business.")
	}
	if key == "" {
		return "", platform.BadRequest("idempotency_key_required", "Send an Idempotency-Key with a checkout.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	view, err := s.Billing(ctx)
	if err != nil {
		return "", err
	}
	switch view.Status {
	case "active", "trialing", "past_due":
		return "", platform.Conflict("already_subscribed", "This workspace already has a plan. Change it in Manage billing.")
	}
	live := s.stripeFor(ctx).LiveKey()
	if live && !s.d.Config.LiveSpendOK {
		return "", platform.Conflict("live_spend_off", "Live spend is off for this install, so FounderOS won't start a paid plan. Set FOS_LIVE_SPEND_OK=1 to allow it.")
	}
	var pp PlanPrice
	for _, p := range view.Plans {
		if p.Plan == in.Plan {
			pp = p
		}
	}
	now := s.now()
	if in.ConfirmToken == "" || !b.validToken(in.ConfirmToken, sc.WorkspaceID, in.Plan, pp.Amount, now) {
		exp := now.Add(10 * time.Minute).Truncate(time.Second)
		line := fmt.Sprintf("%s's price isn't set in Stripe yet.", planLabel[in.Plan])
		if pp.Amount != nil && pp.Currency != nil {
			iv := "month"
			if pp.Interval != nil {
				iv = *pp.Interval
			}
			line = fmt.Sprintf("%s costs %s a %s, billed by Stripe.", planLabel[in.Plan], money0(*pp.Amount, *pp.Currency), iv)
		}
		lines := []string{line, "You confirm the payment on Stripe's own page."}
		if !live {
			lines = append(lines, "This is Stripe's test mode: no card is charged.")
		}
		d := CheckoutConfirm{Title: "Choose " + planLabel[in.Plan] + "?", Lines: lines, ConfirmLabel: "Continue to Stripe",
			AmountCents: pp.Amount, ConfirmToken: b.sign(sc.WorkspaceID, in.Plan, pp.Amount, exp), ExpiresAt: exp}
		return "", platform.ConfirmRequired(strings.Join(lines, " ")).WithDetail(d)
	}
	var est *float64
	if pp.Amount != nil {
		v := float64(*pp.Amount)
		est = &v
	}
	res, err := s.d.Spend.Reserve(ctx, platform.SpendRequest{Scope: platform.SpendScope{Kind: platform.UsageOther, Module: Module, UserID: sc.UserID},
		EstimateCents: est, Statement: "A " + planLabel[in.Plan] + " plan.", Confirmed: true, Live: live})
	if err != nil {
		return "", err
	}
	defer func() { _ = s.d.Spend.Release(context.WithoutCancel(ctx), res) }()
	cust, err := s.stripeFor(ctx).EnsureCustomer(ctx, sc.WorkspaceID, key)
	if err != nil {
		return "", err
	}
	url, err := s.stripeFor(ctx).Checkout(ctx, sc.WorkspaceID, cust, in.Plan, returnURL("/usage/billing?checkout=done"), returnURL("/usage/billing"), key)
	if err != nil {
		return "", err
	}
	err = s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO fos_billing_accounts (workspace_id, stripe_customer_id, livemode) VALUES ($1, $2, $3)
			ON CONFLICT (workspace_id) DO UPDATE SET stripe_customer_id = $2`, sc.WorkspaceID, cust, live); err != nil {
			return err
		}
		_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: "billing.checkout", SubjectKind: "billing",
			Summary: "Opened Stripe Checkout for the " + planLabel[in.Plan] + " plan.", Data: map[string]any{"plan": in.Plan}})
		return err
	})
	return url, err
}

func money0(amount int64, currency string) string {
	if strings.EqualFold(currency, "usd") {
		return fmt.Sprintf("$%.2f", float64(amount)/100)
	}
	return fmt.Sprintf("%.2f %s", float64(amount)/100, strings.ToUpper(currency))
}

// ---- the webhook (POST /api/v1/fos-hooks/stripe) ----

// StripeEvents are the events the webhook applies (§6.7).
var StripeEvents = []string{"customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
	"invoice.paid", "invoice.payment_failed"}

type stripeObject struct {
	ID                string            `json:"id"`
	Object            string            `json:"object"`
	Customer          json.RawMessage   `json:"customer"`
	Status            string            `json:"status"`
	Metadata          map[string]string `json:"metadata"`
	CancelAtPeriodEnd bool              `json:"cancel_at_period_end"`
	Livemode          bool              `json:"livemode"`
	Items             *struct {
		Data []struct {
			CurrentPeriodEnd int64 `json:"current_period_end"`
			Price            *struct {
				ID string `json:"id"`
			} `json:"price"`
		} `json:"data"`
	} `json:"items"`
	Number           string `json:"number"`
	AmountDue        int64  `json:"amount_due"`
	AmountPaid       int64  `json:"amount_paid"`
	Currency         string `json:"currency"`
	Created          int64  `json:"created"`
	HostedInvoiceURL string `json:"hosted_invoice_url"`
	InvoicePDF       string `json:"invoice_pdf"`
	Parent           *struct {
		SubscriptionDetails *struct {
			Metadata map[string]string `json:"metadata"`
		} `json:"subscription_details"`
	} `json:"parent"`
}

func (o stripeObject) customerID() string {
	var s string
	if json.Unmarshal(o.Customer, &s) == nil {
		return s
	}
	var c struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(o.Customer, &c)
	return c.ID
}

func (o stripeObject) workspace() string {
	if v := o.Metadata["fos_workspace_id"]; v != "" {
		return v
	}
	if o.Parent != nil && o.Parent.SubscriptionDetails != nil {
		return o.Parent.SubscriptionDetails.Metadata["fos_workspace_id"]
	}
	return ""
}

// StripeHook verifies and files one event. Missing signature is 400; with
// no Stripe client or webhook secret, 503; a repeat event id is
// acknowledged once (fos_idempotency).
func (s *Service) StripeHook(ctx context.Context, payload []byte, sig string) error {
	if strings.TrimSpace(sig) == "" {
		return platform.BadRequest("bad_signature", "The event isn't signed (Stripe-Signature).")
	}
	b := s.bill()
	if b.client == nil || !b.webhook {
		return platform.NotConfigured("Stripe webhooks (STRIPE_WEBHOOK_SECRET)", BillingSetup)
	}
	ev, err := b.client.Verify(payload, sig)
	if err != nil {
		return platform.BadRequest("bad_signature", "The event's signature doesn't match.")
	}
	var obj stripeObject
	_ = json.Unmarshal(ev.Object, &obj)
	ws, ok := s.workspaceForStripe(ctx, obj)
	if !ok {
		s.d.Log.Info("usage: dropped a Stripe event with no workspace", "event", ev.ID, "type", ev.Type)
		return nil
	}
	jctx := platform.JobScope(ctx, ws, "fos-hooks-stripe")
	sum := sha256.Sum256(payload)
	fresh := false
	if err := s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `INSERT INTO fos_idempotency (workspace_id, key, route, request_hash, response_status, created_at)
			VALUES ($1, $2, 'POST /api/v1/fos-hooks/stripe', $3, 204, $4) ON CONFLICT (workspace_id, key, route) DO NOTHING`,
			ws, "stripe:"+ev.ID, hex.EncodeToString(sum[:]), s.now())
		fresh = err == nil && tag.RowsAffected() == 1
		return err
	}); err != nil || !fresh {
		return err
	}
	if !contains(StripeEvents, ev.Type) {
		return nil
	}
	return s.d.Tx(jctx, func(ctx context.Context, tx pgx.Tx) error {
		cust := obj.customerID()
		switch obj.Object {
		case "subscription":
			status := normStatus(obj.Status)
			if ev.Type == "customer.subscription.deleted" {
				status = "canceled"
			}
			var priceID, plan *string
			var end *time.Time
			if obj.Items != nil && len(obj.Items.Data) > 0 {
				it := obj.Items.Data[0]
				if it.Price != nil {
					priceID = &it.Price.ID
					if p := planForPrice(it.Price.ID); p != "" {
						plan = &p
					}
				}
				if it.CurrentPeriodEnd > 0 {
					t := time.Unix(it.CurrentPeriodEnd, 0).UTC()
					end = &t
				}
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_billing_accounts (workspace_id, stripe_customer_id, subscription_id, price_id, plan, status,
					current_period_end, cancel_at_period_end, livemode, synced_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
				ON CONFLICT (workspace_id) DO UPDATE SET stripe_customer_id = EXCLUDED.stripe_customer_id, subscription_id = EXCLUDED.subscription_id,
					price_id = EXCLUDED.price_id, plan = coalesce(EXCLUDED.plan, fos_billing_accounts.plan), status = EXCLUDED.status,
					current_period_end = EXCLUDED.current_period_end, cancel_at_period_end = EXCLUDED.cancel_at_period_end,
					livemode = EXCLUDED.livemode, synced_at = EXCLUDED.synced_at, sync_error = NULL`,
				ws, nullable(cust), obj.ID, priceID, plan, status, end, obj.CancelAtPeriodEnd, obj.Livemode, s.now()); err != nil {
				return err
			}
			_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: "billing.updated", SubjectKind: "billing",
				Summary: "Stripe says the plan is " + status + ".", Data: map[string]any{"status": status}})
			return err
		case "invoice":
			in := StripeInvoice{ID: obj.ID, CustomerID: cust, Number: obj.Number, Status: obj.Status, AmountDue: obj.AmountDue,
				AmountPaid: obj.AmountPaid, Currency: obj.Currency, HostedURL: obj.HostedInvoiceURL, PDF: obj.InvoicePDF}
			if obj.Created > 0 {
				in.Created = time.Unix(obj.Created, 0).UTC()
			}
			if err := upsertInvoice(ctx, tx, in, s.now()); err != nil {
				return err
			}
			if ev.Type == "invoice.payment_failed" {
				if _, err := tx.Exec(ctx, `UPDATE fos_billing_accounts SET status = 'past_due', synced_at = $1 WHERE status IN ('active', 'trialing')`, s.now()); err != nil {
					return err
				}
			}
			_, err := s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicUsage, Type: "billing.updated", SubjectKind: "billing",
				Summary: "Stripe sent invoice " + obj.Number + " (" + obj.Status + ").", Data: map[string]any{"status": obj.Status}})
			return err
		}
		return nil
	})
}

func planForPrice(id string) string {
	for _, p := range Plans {
		if v := os.Getenv("STRIPE_PRICE_" + strings.ToUpper(p)); v != "" && v == id {
			return p
		}
	}
	if id == "price_fake_pro" {
		return "pro"
	}
	return ""
}

// workspaceForStripe is the event's fos_workspace_id, else the workspace
// whose account holds the customer (a loop over workspaces, no bypass).
func (s *Service) workspaceForStripe(ctx context.Context, obj stripeObject) (uuid.UUID, bool) {
	if id, err := uuid.Parse(obj.workspace()); err == nil {
		return id, true
	}
	cust := obj.customerID()
	if cust == "" {
		return uuid.Nil, false
	}
	ids, err := s.workspaces(ctx)
	if err != nil {
		return uuid.Nil, false
	}
	for _, w := range ids {
		var n int
		_ = s.d.Tx(platform.JobScope(ctx, w, "fos-hooks-stripe"), func(ctx context.Context, tx pgx.Tx) error {
			return tx.QueryRow(ctx, `SELECT count(*) FROM fos_billing_accounts WHERE stripe_customer_id = $1`, cust).Scan(&n)
		})
		if n > 0 {
			return w, true
		}
	}
	return uuid.Nil, false
}

func randRead(b []byte) (int, error) { return rand.Read(b) }
