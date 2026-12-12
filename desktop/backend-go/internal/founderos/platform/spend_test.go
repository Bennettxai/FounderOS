package platform

import (
	"context"
	"errors"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func cents(v float64) *float64 { return &v }

func spendCtx(e *env, tn tenant) context.Context {
	return WithScope(context.Background(), userScope(tn.ws, tn.owner, RoleOwner))
}

func (e *env) budget(ws uuid.UUID, kind string, id *string, capCents int64, alert int, hard bool) {
	e.t.Helper()
	if _, err := e.pool.Exec(context.Background(), `
		INSERT INTO fos_budgets (workspace_id, scope_kind, scope_id, cap_cents, alert_pct, hard_stop)
		VALUES ($1, $2, $3, $4, $5, $6)`, ws, kind, id, capCents, alert, hard); err != nil {
		e.t.Fatalf("seed budget: %v", err)
	}
}

func wantCode(t *testing.T, err error, status int, code string) *Error {
	t.Helper()
	var fe *Error
	if !errors.As(err, &fe) || fe.Status != status || fe.Code != code {
		t.Fatalf("want %d %s, got %v", status, code, err)
	}
	return fe
}

func reservationState(t *testing.T, e *env, id uuid.UUID) (state string, settled *float64) {
	t.Helper()
	if err := e.pool.QueryRow(context.Background(), `SELECT state, settled_cents::float8 FROM fos_spend_reservations WHERE id = $1`, id).Scan(&state, &settled); err != nil {
		t.Fatal(err)
	}
	return
}

func TestSpendReserveAndSettle(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("spend-settle")
	ctx := spendCtx(e, tn)
	r, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM, Module: "agents"}, EstimateCents: cents(10)})
	if err != nil {
		t.Fatal(err)
	}
	if r.EstimateCents != 10 || r.Ratio != 1 || r.Scope.UserID != tn.owner.ID {
		t.Fatalf("reservation %+v", r)
	}
	ev, err := e.d.Spend.Record(ctx, UsageEvent{Kind: UsageLLM, Quantity: 1200, Unit: "token", CostCents: cents(12.34567), Module: "agents", Reservation: &r.ID, Provider: "stub", Model: "m"})
	if err != nil {
		t.Fatal(err)
	}
	if err := e.d.Spend.Settle(ctx, r, cents(12.34567), &ev); err != nil {
		t.Fatal(err)
	}
	st, settled := reservationState(t, e, r.ID)
	if st != "settled" || settled == nil || math.Abs(*settled-12.3457) > 1e-9 {
		t.Fatalf("state %s settled %v", st, settled)
	}
	if err := e.d.Spend.Settle(ctx, r, cents(1), nil); !errors.Is(err, ErrReservationClosed) {
		t.Fatalf("second settle: %v", err)
	}
	r2, _ := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM}, EstimateCents: cents(3)})
	if err := e.d.Spend.Release(ctx, r2); err != nil {
		t.Fatal(err)
	}
	if st, _ := reservationState(t, e, r2.ID); st != "released" {
		t.Fatalf("released state %s", st)
	}
}

func TestSpendRefusesOverHardCap(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("spend-cap")
	ctx := spendCtx(e, tn)
	e.budget(tn.ws, "workspace", nil, 100, 80, true)
	if _, err := e.d.Spend.Record(ctx, UsageEvent{Kind: UsageCompute, Quantity: 1, Unit: "hour", CostCents: cents(95)}); err != nil {
		t.Fatal(err)
	}
	_, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}, EstimateCents: cents(10)})
	fe := wantCode(t, err, 409, "budget_exceeded")
	if !strings.Contains(fe.Message, "workspace budget") || !strings.Contains(fe.Message, "$0.95 of $1.00") {
		t.Fatalf("message %q", fe.Message)
	}
	// Under the cap it holds; held money counts against the next reservation.
	if _, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}, EstimateCents: cents(4)}); err != nil {
		t.Fatal(err)
	}
	_, err = e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}, EstimateCents: cents(2)})
	wantCode(t, err, 409, "budget_exceeded")
	// An unknown cost is refused once used reaches the cap.
	_, err = e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}})
	if err != nil {
		t.Fatalf("unknown estimate under cap: %v", err)
	}
	if _, err := e.d.Spend.Record(ctx, UsageEvent{Kind: UsageCompute, Quantity: 1, Unit: "hour", CostCents: cents(10)}); err != nil {
		t.Fatal(err)
	}
	_, err = e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}})
	wantCode(t, err, 409, "budget_exceeded")
}

func TestSpendScopedBudgetsMatchOnlyTheirScope(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("spend-scope")
	ctx := spendCtx(e, tn)
	studio := "studio"
	e.budget(tn.ws, "module", &studio, 100, 80, true)
	if _, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM, Module: "agents"}, EstimateCents: cents(500)}); err != nil {
		t.Fatalf("other module is not capped: %v", err)
	}
	_, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM, Module: "studio"}, EstimateCents: cents(500)})
	fe := wantCode(t, err, 409, "budget_exceeded")
	if !strings.Contains(fe.Message, "Studio budget") {
		t.Fatalf("message %q", fe.Message)
	}
}

func TestSpendConfirmRequiredThenConfirm(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("spend-confirm")
	ctx := spendCtx(e, tn)
	req := SpendRequest{Scope: SpendScope{Kind: UsageCompute, Module: "compute"}, EstimateCents: cents(40),
		Statement: "Starting the computer costs about $0.40 an hour.", RequireConfirm: true}
	_, err := e.d.Spend.Reserve(ctx, req)
	fe := wantCode(t, err, 412, "confirm_required")
	if !strings.HasPrefix(fe.Message, "Starting the computer costs about $0.40 an hour.") {
		t.Fatalf("statement %q", fe.Message)
	}
	req.Confirmed = true
	if _, err := e.d.Spend.Reserve(ctx, req); err != nil {
		t.Fatalf("confirmed: %v", err)
	}

	// A soft budget that would be passed asks first, then allows.
	llm := "llm"
	e.budget(tn.ws, "kind", &llm, 100, 80, false)
	soft := SpendRequest{Scope: SpendScope{Kind: UsageLLM}, EstimateCents: cents(150)}
	_, err = e.d.Spend.Reserve(ctx, soft)
	fe = wantCode(t, err, 412, "confirm_required")
	if !strings.Contains(fe.Message, "passes the LLM budget ($1.00). It isn't a hard stop.") {
		t.Fatalf("soft statement %q", fe.Message)
	}
	soft.Confirmed = true
	if _, err := e.d.Spend.Reserve(ctx, soft); err != nil {
		t.Fatal(err)
	}
	// Under the cap, a non-confirming action runs without asking.
	if _, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageOE}, EstimateCents: cents(1)}); err != nil {
		t.Fatal(err)
	}
}

func TestSpendLiveGuard(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("spend-live")
	ctx := spendCtx(e, tn)
	// The default install (FOS_LIVE_SPEND_OK unset, cap 0) runs fakes only.
	_, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM}, EstimateCents: cents(1), Live: true})
	wantCode(t, err, 409, "live_spend_off")
	if ok, _, _ := e.d.Spend.LiveAllowed(); ok {
		t.Fatal("live spend allowed by default")
	}
	// Fake spend is never blocked by the guard.
	if _, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM}, EstimateCents: cents(1)}); err != nil {
		t.Fatal(err)
	}

	sp := NewSpend(e.pool, e.d.Activity, e.clock.now, true, 1.00) // $1 cap
	a, err := sp.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM}, EstimateCents: cents(60), Live: true})
	if err != nil {
		t.Fatal(err)
	}
	_, err = sp.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM}, EstimateCents: cents(50), Live: true})
	wantCode(t, err, 409, "live_spend_cap")
	if err := sp.Settle(ctx, a, cents(30), nil); err != nil {
		t.Fatal(err)
	}
	if _, _, used := sp.LiveAllowed(); used != 30 {
		t.Fatalf("live used %v after settle, want 30", used)
	}
	if _, err := sp.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageLLM}, EstimateCents: cents(50), Live: true}); err != nil {
		t.Fatalf("after settle: %v", err)
	}
}

func TestSpendEstimatesCalibrate(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("spend-calib")
	ctx := spendCtx(e, tn)
	want := 1.0
	for i := 0; i < CalibrationMinSamples; i++ {
		r, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageApify}, EstimateCents: cents(10)})
		if err != nil {
			t.Fatal(err)
		}
		if i < CalibrationMinSamples && r.Ratio != 1 {
			t.Fatalf("ratio %v applied with %d samples", r.Ratio, i)
		}
		e.clock.add(time.Second)
		if err := e.d.Spend.Settle(ctx, r, cents(20), nil); err != nil {
			t.Fatal(err)
		}
		want = EMA(want, 2)
	}
	r, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageApify}, EstimateCents: cents(10)})
	if err != nil {
		t.Fatal(err)
	}
	if math.Abs(r.Ratio-want) > 1e-6 || math.Abs(r.EstimateCents-roundCents(10*want)) > 1e-6 {
		t.Fatalf("ratio %v estimate %v, want ratio %v", r.Ratio, r.EstimateCents, want)
	}
	// Calibration is per kind.
	other, _ := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageSTT}, EstimateCents: cents(10)})
	if other.Ratio != 1 {
		t.Fatalf("stt ratio %v", other.Ratio)
	}
}

func TestSpendHoldsExpire(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("spend-expire")
	ctx := spendCtx(e, tn)
	e.budget(tn.ws, "workspace", nil, 100, 80, true)
	r, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}, EstimateCents: cents(90)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}, EstimateCents: cents(20)}); err == nil {
		t.Fatal("hold should count against the cap")
	}
	e.clock.add(DefaultHoldTTL + time.Minute)
	n, err := e.d.Spend.ExpireHolds(JobScope(context.Background(), tn.ws, "test"))
	if err != nil || n != 1 {
		t.Fatalf("expired %d, %v", n, err)
	}
	if st, _ := reservationState(t, e, r.ID); st != "expired" {
		t.Fatalf("state %s", st)
	}
	if _, err := e.d.Spend.Reserve(ctx, SpendRequest{Scope: SpendScope{Kind: UsageCompute}, EstimateCents: cents(20)}); err != nil {
		t.Fatalf("after expiry: %v", err)
	}
}

func TestUsageRecordKeepsUnknownCostNull(t *testing.T) {
	e := newEnv(t)
	tn := e.tenant("usage-null")
	ctx := spendCtx(e, tn)
	in, out := int64(10), int64(5)
	id, err := e.d.Spend.Record(ctx, UsageEvent{Kind: UsageLLM, Quantity: 15, Unit: "token", Model: "unpriced-model", TokensIn: &in, TokensOut: &out, Provider: "openai_compat"})
	if err != nil {
		t.Fatal(err)
	}
	var cost *float64
	var model string
	var user string
	if err := e.pool.QueryRow(context.Background(), `SELECT cost_cents::float8, model, user_id FROM fos_usage_events WHERE id = $1`, id).Scan(&cost, &model, &user); err != nil {
		t.Fatal(err)
	}
	if cost != nil || model != "unpriced-model" || user != tn.owner.ID {
		t.Fatalf("cost %v model %s user %s", cost, model, user)
	}
}
