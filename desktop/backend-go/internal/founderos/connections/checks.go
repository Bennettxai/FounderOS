package connections

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
)

// Error codes a check can end with (§4.2 error_code).
const (
	CodeUnauthorized = "unauthorized"
	CodeTimeout      = "timeout"
	CodeUnreachable  = "unreachable"
	CodeRefused      = "refused"
	CodeBadResponse  = "bad_response"
)

// CheckResult is one check's outcome. Checks only make free read calls
// (§6: checks never spend).
type CheckResult struct {
	OK         bool
	LatencyMS  int
	HTTPStatus int
	ErrorCode  string
	Detail     string
	Degraded   bool
	Warnings   []string
	Meta       map[string]any
	Caps       map[string]CapResult
}

// CapResult is one capability's part of a check.
type CapResult struct {
	OK     bool
	Detail string
}

// checkInput is what a check gets: the credential's plain values (they
// never leave the check), the OAuth token, the HTTP client and the base URL
// (the vendor's unless a test points it at a fixture server).
type checkInput struct {
	creds map[string]string
	token string
	hc    *http.Client
	base  string
}

func (in checkInput) baseOr(def string) string {
	if in.base != "" {
		return strings.TrimRight(in.base, "/")
	}
	return strings.TrimRight(def, "/")
}

type checkFunc func(ctx context.Context, in checkInput) CheckResult

// checks maps a slug to its check. Entries without one (zernio, trakyo,
// fathom) stay Key saved: their read-only paths aren't pinned by a fixture
// yet (§11 Q4).
var checks = map[string]checkFunc{
	"optimalengine":  checkOE,
	"miosa":          checkMIOSA,
	"contentlab":     checkCINTEL,
	"llm":            checkLLM,
	"apify":          bearerJSON("https://api.apify.com", "/v2/users/me", "Apify", nil),
	"attio":          checkAttio,
	"gohighlevel":    checkGHL,
	"stripe":         checkStripe,
	"manychat":       checkManyChat,
	"gmail":          oauthGET("https://gmail.googleapis.com", "/gmail/v1/users/me/profile", "Gmail", nil),
	"googlecalendar": oauthGET("https://www.googleapis.com", "/calendar/v3/users/me/calendarList?maxResults=1", "Google Calendar", nil),
	"microsoft":      oauthGET("https://graph.microsoft.com", "/v1.0/me", "Outlook", nil),
	"slack":          checkSlack,
	"notion":         oauthGET("https://api.notion.com", "/v1/users/me", "Notion", map[string]string{"Notion-Version": "2022-06-28"}),
	"linear":         checkLinear,
	"hubspot":        oauthGET("https://api.hubapi.com", "/account-info/v3/details", "HubSpot", nil),
	"clickup":        oauthGET("https://api.clickup.com", "/api/v2/user", "ClickUp", nil),
	"airtable":       oauthGET("https://api.airtable.com", "/v0/meta/whoami", "Airtable", nil),
}

// noCheckDetail is the Key saved line for entries with no free check.
var noCheckDetail = map[string]string{
	"zernio": "Key saved. Zernio's read-only check isn't pinned yet, so it isn't called.",
	"trakyo": "Key saved. Trakyo's read-only check isn't pinned yet, so it isn't called.",
	"fathom": "Signed in, not checked.",
}

// HasCheck reports whether slug has a free check.
func HasCheck(slug string) bool { _, ok := checks[slug]; return ok }

// ---- HTTP helpers ----

type httpResult struct {
	status  int
	body    []byte
	latency time.Duration
	err     error
}

func doHTTP(ctx context.Context, hc *http.Client, method, u string, hdr map[string]string, body []byte) httpResult {
	start := time.Now()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, u, rd)
	if err != nil {
		return httpResult{err: err}
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "FounderOS-connections-check")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	resp, err := hc.Do(req)
	if err != nil {
		return httpResult{err: err, latency: time.Since(start)}
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return httpResult{status: resp.StatusCode, body: raw, latency: time.Since(start), err: err}
}

// failNet turns a transport error into a result.
func failNet(ctx context.Context, name string, err error, lat time.Duration) CheckResult {
	r := CheckResult{LatencyMS: int(lat / time.Millisecond)}
	var ne net.Error
	switch {
	case errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()):
		r.ErrorCode, r.Detail = CodeTimeout, name+" didn't answer within the check's time limit."
	default:
		r.ErrorCode, r.Detail = CodeUnreachable, name+" couldn't be reached: "+shortErr(err)
	}
	return r
}

func shortErr(err error) string {
	s := err.Error()
	var ue *url.Error
	if errors.As(err, &ue) && ue.Err != nil {
		s = ue.Err.Error()
	}
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// failStatus turns a non-2xx answer into a result, with the provider's own
// message when the body has one.
func failStatus(name string, h httpResult) CheckResult {
	r := CheckResult{HTTPStatus: h.status, LatencyMS: int(h.latency / time.Millisecond)}
	msg := providerMessage(h.body)
	switch h.status {
	case http.StatusUnauthorized, http.StatusForbidden:
		r.ErrorCode = CodeUnauthorized
		r.Detail = fmt.Sprintf("%s refused the key (HTTP %d).", name, h.status)
	default:
		r.ErrorCode = CodeRefused
		r.Detail = fmt.Sprintf("%s answered HTTP %d.", name, h.status)
	}
	if msg != "" {
		r.Detail += " " + msg
	}
	return r
}

// providerMessage pulls a human message out of common error bodies.
func providerMessage(body []byte) string {
	var v map[string]any
	if json.Unmarshal(body, &v) != nil {
		return ""
	}
	pick := func(m map[string]any) string {
		for _, k := range []string{"message", "error_description", "detail", "error"} {
			if s, ok := m[k].(string); ok && s != "" {
				return s
			}
		}
		return ""
	}
	if e, ok := v["error"].(map[string]any); ok {
		if s := pick(e); s != "" {
			return trimMsg(s)
		}
	}
	return trimMsg(pick(v))
}

func trimMsg(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

func okResult(h httpResult) CheckResult {
	return CheckResult{OK: true, HTTPStatus: h.status, LatencyMS: int(h.latency / time.Millisecond)}
}

// getJSON runs one GET and decodes a 2xx body into out (when out isn't nil).
func getJSON(ctx context.Context, in checkInput, name, u string, hdr map[string]string, out any) (CheckResult, bool) {
	h := doHTTP(ctx, in.hc, http.MethodGet, u, hdr, nil)
	if h.err != nil && h.status == 0 {
		return failNet(ctx, name, h.err, h.latency), false
	}
	if h.status < 200 || h.status > 299 {
		return failStatus(name, h), false
	}
	if out != nil {
		if err := json.Unmarshal(h.body, out); err != nil {
			r := okResult(h)
			r.OK, r.ErrorCode, r.Detail = false, CodeBadResponse, name+" answered, but not with JSON."
			return r, false
		}
	}
	return okResult(h), true
}

func badResponse(r CheckResult, detail string) CheckResult {
	r.OK, r.ErrorCode, r.Detail = false, CodeBadResponse, detail
	return r
}

// bearerJSON is a GET with "Authorization: Bearer <first secret field>".
func bearerJSON(def, path, name string, hdr map[string]string) checkFunc {
	return func(ctx context.Context, in checkInput) CheckResult {
		h := map[string]string{"Authorization": "Bearer " + firstSecret(in.creds)}
		for k, v := range hdr {
			h[k] = v
		}
		r, _ := getJSON(ctx, in, name, in.baseOr(def)+path, h, nil)
		return r
	}
}

// oauthGET is an identity call with the user's token.
func oauthGET(def, path, name string, hdr map[string]string) checkFunc {
	return func(ctx context.Context, in checkInput) CheckResult {
		h := map[string]string{"Authorization": "Bearer " + in.token}
		for k, v := range hdr {
			h[k] = v
		}
		r, _ := getJSON(ctx, in, name, in.baseOr(def)+path, h, nil)
		return r
	}
}

func firstSecret(c map[string]string) string {
	for _, k := range []string{"APIFY_TOKEN", "ATTIO_API_KEY", "GHL_API_KEY", "STRIPE_SECRET_KEY", "MANYCHAT_API_KEY"} {
		if v := c[k]; v != "" {
			return v
		}
	}
	return ""
}

// ---- per-service checks ----

// checkOE is GET /api/health with the workspace's scoped key (the
// bootstrap key until the workspace's link exists). Degraded stays Live
// with its warnings shown.
func checkOE(ctx context.Context, in checkInput) CheckResult {
	key := in.creds["workspace_key"]
	if key == "" {
		key = in.creds["OPTIMAL_BOOTSTRAP_KEY"]
	}
	start := time.Now()
	h, err := oe.New(in.baseOr(in.creds["OPTIMAL_ENGINE_URL"]), key, in.hc).Health(ctx)
	lat := time.Since(start)
	if err != nil {
		if st := oe.StatusOf(err); st != 0 {
			return failStatus("OptimalEngine", httpResult{status: st, latency: lat})
		}
		var se *json.SyntaxError
		if errors.As(err, &se) {
			return CheckResult{ErrorCode: CodeBadResponse, Detail: "OptimalEngine answered, but not with JSON.", LatencyMS: int(lat / time.Millisecond)}
		}
		return failNet(ctx, "OptimalEngine", err, lat)
	}
	r := CheckResult{OK: true, HTTPStatus: http.StatusOK, LatencyMS: int(lat / time.Millisecond), Meta: map[string]any{}}
	if in.creds["workspace_key"] != "" {
		r.Meta["key"] = "workspace"
	} else {
		r.Meta["key"] = "install"
	}
	switch h.Status {
	case "ok", "up", "":
	case "degraded":
		r.Degraded = true
	default:
		return badResponse(r, "OptimalEngine reports "+h.Status+".")
	}
	r.Warnings = append(oeWarnings(h.Degraded), oeWarnings(h.Warnings)...)
	if len(r.Warnings) > 0 {
		r.Degraded = true
	}
	if r.Degraded && len(r.Warnings) == 0 {
		r.Warnings = []string{"OptimalEngine reports degraded."}
	}
	return r
}

// oeWarnings reads OE's degraded/warnings field (a list, an object or a
// flag) into sentences. An embedder that's down means keyword-only search.
func oeWarnings(raw json.RawMessage) []string {
	if len(raw) == 0 || string(raw) == "null" || string(raw) == "false" || string(raw) == "[]" || string(raw) == "{}" {
		return nil
	}
	var parts []string
	var list []any
	var obj map[string]any
	switch {
	case json.Unmarshal(raw, &list) == nil:
		for _, x := range list {
			parts = append(parts, fmt.Sprint(x))
		}
	case json.Unmarshal(raw, &obj) == nil:
		for k, v := range obj {
			parts = append(parts, k+": "+fmt.Sprint(v))
		}
	default:
		parts = []string{strings.Trim(string(raw), `"`)}
	}
	var out []string
	for _, p := range parts {
		if strings.Contains(strings.ToLower(p), "embed") {
			out = append(out, "Embedder down. Search is keyword only.")
			continue
		}
		out = append(out, trimMsg(p))
	}
	return dedupe(out)
}

func dedupe(in []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, s := range in {
		if !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// checkMIOSA is the client's credits balance call: 200 with a balance.
func checkMIOSA(ctx context.Context, in checkInput) CheckResult {
	base := in.baseOr(in.creds["MIOSA_BASE_URL"])
	if base == "" {
		base = miosa.DefaultBaseURL
	}
	c := miosa.NewREST(miosa.Options{BaseURL: base, APIKey: in.creds["FOS_MIOSA_API_KEY"], HTTP: in.hc, Retries: -1})
	start := time.Now()
	b, err := c.CreditsBalance(ctx)
	lat := time.Since(start)
	if err != nil {
		var me *miosa.Error
		if errors.As(err, &me) {
			h := httpResult{status: me.Status, latency: lat}
			r := failStatus("Cloud computers", h)
			if me.Message != "" {
				r.Detail += " " + trimMsg(me.Message)
			}
			return r
		}
		return failNet(ctx, "Cloud computers", err, lat)
	}
	r := CheckResult{OK: true, HTTPStatus: http.StatusOK, LatencyMS: int(lat / time.Millisecond)}
	if b.Balance == nil {
		return badResponse(r, "Cloud computers answered without a credits balance.")
	}
	return r
}

// checkCINTEL is GET /api/v1/health, then /api/v1/health/details with
// X-Internal-Key; Apify and Gemini come from the details.
func checkCINTEL(ctx context.Context, in checkInput) CheckResult {
	base := in.baseOr(in.creds["CINTEL_URL"])
	r, ok := getJSON(ctx, in, "The Content Lab engine", base+"/api/v1/health", nil, nil)
	if !ok {
		return r
	}
	var details map[string]any
	r, ok = getJSON(ctx, in, "The Content Lab engine", base+"/api/v1/health/details", map[string]string{"X-Internal-Key": in.creds["CINTEL_INTERNAL_KEY"]}, &details)
	if !ok {
		return r
	}
	r.Caps = map[string]CapResult{}
	for _, capID := range []string{"apify", "gemini"} {
		r.Caps[capID] = detailCheck(details, capID)
	}
	return r
}

// detailCheck finds a named check in a health-details body: top level or
// under "checks"/"services"/"info", as a flag, a status string or an
// object with status/ok. The shape is from research/05 §2.2 (not called
// live yet); a missing check reads not ok with that said.
func detailCheck(details map[string]any, name string) CapResult {
	var v any
	for _, holder := range []string{"", "checks", "services", "info", "details"} {
		m := details
		if holder != "" {
			sub, _ := details[holder].(map[string]any)
			m = sub
		}
		if m == nil {
			continue
		}
		if x, ok := m[name]; ok {
			v = x
			break
		}
	}
	okWord := func(s string) bool {
		switch strings.ToLower(s) {
		case "ok", "up", "healthy", "pass", "configured", "true":
			return true
		}
		return false
	}
	switch x := v.(type) {
	case nil:
		return CapResult{Detail: "The engine's health details don't report " + name + "."}
	case bool:
		if x {
			return CapResult{OK: true}
		}
	case string:
		if okWord(x) {
			return CapResult{OK: true}
		}
		return CapResult{Detail: trimMsg(name + " reports " + x + ".")}
	case map[string]any:
		if b, ok := x["ok"].(bool); ok && b {
			return CapResult{OK: true}
		}
		if s, ok := x["status"].(string); ok && okWord(s) {
			return CapResult{OK: true}
		}
		if s, ok := x["message"].(string); ok && s != "" {
			return CapResult{Detail: trimMsg(s)}
		}
	}
	return CapResult{Detail: name + " is not working on the engine."}
}

// checkLLM lists models (no tokens spent): Anthropic when its key is set,
// else the gateway.
func checkLLM(ctx context.Context, in checkInput) CheckResult {
	if k := in.creds["ANTHROPIC_API_KEY"]; k != "" {
		var body struct {
			Data []json.RawMessage `json:"data"`
		}
		r, ok := getJSON(ctx, in, "Anthropic", in.baseOr("https://api.anthropic.com")+"/v1/models?limit=1",
			map[string]string{"x-api-key": k, "anthropic-version": "2023-06-01"}, &body)
		if ok {
			r.Meta = map[string]any{"provider": "anthropic"}
		}
		return r
	}
	base := in.baseOr(in.creds["LLM_GATEWAY_URL"])
	r, ok := getJSON(ctx, in, "The model gateway", base+"/models", map[string]string{"Authorization": "Bearer " + in.creds["LLM_GATEWAY_KEY"]}, nil)
	if ok {
		r.Meta = map[string]any{"provider": "openai_compat"}
	}
	return r
}

// checkAttio is GET /v2/self: 200 and the token active.
func checkAttio(ctx context.Context, in checkInput) CheckResult {
	var body struct {
		Active *bool `json:"active"`
	}
	r, ok := getJSON(ctx, in, "Attio", in.baseOr("https://api.attio.com")+"/v2/self", map[string]string{"Authorization": "Bearer " + in.creds["ATTIO_API_KEY"]}, &body)
	if !ok {
		return r
	}
	if body.Active == nil || !*body.Active {
		r.HTTPStatus = http.StatusOK
		r.OK, r.ErrorCode, r.Detail = false, CodeUnauthorized, "Attio says this token isn't active."
	}
	return r
}

// checkGHL is GET /locations/{GHL_LOCATION_ID}.
func checkGHL(ctx context.Context, in checkInput) CheckResult {
	loc := url.PathEscape(in.creds["GHL_LOCATION_ID"])
	r, _ := getJSON(ctx, in, "GoHighLevel", in.baseOr("https://services.leadconnectorhq.com")+"/locations/"+loc,
		map[string]string{"Authorization": "Bearer " + in.creds["GHL_API_KEY"], "Version": "2021-07-28"}, nil)
	return r
}

// checkStripe is GET /v1/balance; livemode goes in meta (a test key shows
// a "Test mode" badge).
func checkStripe(ctx context.Context, in checkInput) CheckResult {
	var body struct {
		Livemode *bool `json:"livemode"`
	}
	r, ok := getJSON(ctx, in, "Stripe", in.baseOr("https://api.stripe.com")+"/v1/balance", map[string]string{"Authorization": "Bearer " + in.creds["STRIPE_SECRET_KEY"]}, &body)
	if !ok {
		return r
	}
	if body.Livemode == nil {
		return badResponse(r, "Stripe answered without livemode.")
	}
	r.Meta = map[string]any{"livemode": *body.Livemode}
	return r
}

// checkManyChat is GET /fb/page/getInfo: 200 with status success.
func checkManyChat(ctx context.Context, in checkInput) CheckResult {
	var body struct {
		Status string `json:"status"`
	}
	r, ok := getJSON(ctx, in, "ManyChat", in.baseOr("https://api.manychat.com")+"/fb/page/getInfo", map[string]string{"Authorization": "Bearer " + in.creds["MANYCHAT_API_KEY"]}, &body)
	if ok && body.Status != "success" {
		return badResponse(r, "ManyChat answered with status "+trimMsg(body.Status)+".")
	}
	return r
}

// checkSlack is auth.test: Slack answers 200 with ok false on a bad token.
func checkSlack(ctx context.Context, in checkInput) CheckResult {
	var body struct {
		OK    bool   `json:"ok"`
		Error string `json:"error"`
	}
	r, ok := getJSON(ctx, in, "Slack", in.baseOr("https://slack.com")+"/api/auth.test", map[string]string{"Authorization": "Bearer " + in.token}, &body)
	if ok && !body.OK {
		r.OK, r.ErrorCode, r.Detail = false, CodeUnauthorized, "Slack refused the token: "+trimMsg(body.Error)+"."
		if body.Error != "invalid_auth" && body.Error != "not_authed" && body.Error != "token_revoked" && body.Error != "account_inactive" {
			r.ErrorCode = CodeRefused
		}
	}
	return r
}

// checkLinear is the GraphQL query viewer { id }.
func checkLinear(ctx context.Context, in checkInput) CheckResult {
	h := doHTTP(ctx, in.hc, http.MethodPost, in.baseOr("https://api.linear.app")+"/graphql",
		map[string]string{"Authorization": "Bearer " + in.token}, []byte(`{"query":"{ viewer { id } }"}`))
	if h.err != nil && h.status == 0 {
		return failNet(ctx, "Linear", h.err, h.latency)
	}
	if h.status < 200 || h.status > 299 {
		return failStatus("Linear", h)
	}
	var body struct {
		Data struct {
			Viewer struct {
				ID string `json:"id"`
			} `json:"viewer"`
		} `json:"data"`
	}
	r := okResult(h)
	if json.Unmarshal(h.body, &body) != nil || body.Data.Viewer.ID == "" {
		return badResponse(r, "Linear answered without a viewer.")
	}
	return r
}
