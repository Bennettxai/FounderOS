package studio

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// healthTTL is how long a live health answer is reused (Connections and the
// calendar both ask; the provider sees at most one call a minute).
const healthTTL = time.Minute

// cachedHealth memoises one provider's health for healthTTL.
type cachedHealth struct {
	mu    sync.Mutex
	at    time.Time
	value platform.ServiceHealth
	check func(context.Context) platform.ServiceHealth
	now   func() time.Time
}

func (c *cachedHealth) get(ctx context.Context) platform.ServiceHealth {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.at.IsZero() && c.now().Sub(c.at) < healthTTL {
		return c.value
	}
	c.value = c.check(ctx)
	c.at = c.now()
	return c.value
}

// ---- Zernio health ----

// Health calls GET /accounts: live when Zernio answers with the key, error
// (with Zernio's own words, key redacted) when it refuses.
func (z httpZernio) Health(ctx context.Context) platform.ServiceHealth {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	accts, err := z.Accounts(ctx)
	if err != nil {
		return platform.ServiceHealth{State: platform.StateError, Detail: platform.AsError(err).Message}
	}
	names := []string{}
	for _, p := range []string{"instagram", "facebook"} {
		if a, ok := accts[p]; ok {
			names = append(names, a.Name+" ("+p+")")
		}
	}
	if len(names) == 0 {
		return platform.ServiceHealth{State: platform.StateLive, Detail: "No Instagram or Facebook account connected."}
	}
	return platform.ServiceHealth{State: platform.StateLive, Detail: "Posts to " + strings.Join(names, " and ") + "."}
}

// ---- Apify (live) ----

// apifyAnglesActor is the Instagram scraper Find angles runs (hashtag
// search, posts out). Its input shape is a §13.1 live check.
const apifyAnglesActor = "apify~instagram-scraper"

// apifyAnglesMaxUSD caps one Find angles run at Apify (maxTotalChargeUsd).
const apifyAnglesMaxUSD = 0.25

// httpApify is the live Apify client for Find angles (APIFY_TOKEN; the
// base URL is APIFY_API_URL or https://api.apify.com/v2). The token goes
// in the Authorization header only, and errors pass through the redacting
// transport.
type httpApify struct {
	token, base   string
	hc            *http.Client
	poll, timeout time.Duration
}

func newHTTPApify(token string) httpApify {
	base := strings.TrimRight(firstNonEmpty(os.Getenv("APIFY_API_URL"), "https://api.apify.com/v2"), "/")
	return httpApify{token: token, base: base, hc: platform.OutboundClient("apify", 30*time.Second), poll: 3 * time.Second, timeout: 3 * time.Minute}
}

func (a httpApify) Configured() bool { return true }
func (a httpApify) Live() bool       { return true }

func (a httpApify) do(ctx context.Context, method, path string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.base+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+a.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := a.hc.Do(req)
	if err != nil {
		return platform.UpstreamFailed("Apify", err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if res.StatusCode >= 300 {
		msg := strings.ReplaceAll(clip(string(b), 300), a.token, "[redacted]")
		return platform.UpstreamFailed("Apify", fmt.Errorf("%s %s: %d %s", method, strings.SplitN(path, "?", 2)[0], res.StatusCode, msg))
	}
	if out != nil {
		return json.Unmarshal(b, out)
	}
	return nil
}

type apifyRun struct {
	ID               string   `json:"id"`
	Status           string   `json:"status"`
	DefaultDatasetID string   `json:"defaultDatasetId"`
	UsageTotalUSD    *float64 `json:"usageTotalUsd"`
}

// SearchInstagram runs the actor on q under the charge cap, waits for it
// (polling, aborting on timeout or cancel), and returns up to 20 posts as
// "url caption" lines for the model.
func (a httpApify) SearchInstagram(ctx context.Context, q string) ([]string, error) {
	q = strings.TrimSpace(q)
	if r := []rune(q); len(r) > 80 {
		q = string(r[:80])
	}
	input := map[string]any{"search": q, "searchType": "hashtag", "searchLimit": 3, "resultsType": "posts", "resultsLimit": 20}
	var start struct {
		Data apifyRun `json:"data"`
	}
	path := "/acts/" + apifyAnglesActor + "/runs?maxTotalChargeUsd=" + url.QueryEscape(fmt.Sprintf("%.2f", apifyAnglesMaxUSD))
	if err := a.do(ctx, http.MethodPost, path, input, &start); err != nil {
		return nil, err
	}
	run := start.Data
	if run.ID == "" {
		return nil, platform.UpstreamFailed("Apify", fmt.Errorf("no run id"))
	}
	deadline := time.Now().Add(a.timeout)
	for run.Status == "" || run.Status == "READY" || run.Status == "RUNNING" {
		if time.Now().After(deadline) || ctx.Err() != nil {
			// The run is paid for either way; stop it so it costs no more.
			_ = a.do(context.WithoutCancel(ctx), http.MethodPost, "/actor-runs/"+run.ID+"/abort", nil, nil)
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, platform.UpstreamFailed("Apify", fmt.Errorf("the Instagram search didn't finish in %s", a.timeout))
		}
		select {
		case <-ctx.Done():
			continue
		case <-time.After(a.poll):
		}
		var st struct {
			Data apifyRun `json:"data"`
		}
		if err := a.do(ctx, http.MethodGet, "/actor-runs/"+run.ID, nil, &st); err != nil {
			return nil, err
		}
		run = st.Data
	}
	if run.Status != "SUCCEEDED" || run.DefaultDatasetID == "" {
		return nil, platform.UpstreamFailed("Apify", fmt.Errorf("the Instagram search ended %s", strings.ToLower(run.Status)))
	}
	var items []struct {
		URL       string `json:"url"`
		ShortCode string `json:"shortCode"`
		Caption   string `json:"caption"`
	}
	if err := a.do(ctx, http.MethodGet, "/datasets/"+run.DefaultDatasetID+"/items?clean=true&limit=20", nil, &items); err != nil {
		return nil, err
	}
	out := make([]string, 0, len(items))
	for _, it := range items {
		u := it.URL
		if u == "" && it.ShortCode != "" {
			u = "https://www.instagram.com/p/" + it.ShortCode + "/"
		}
		if u == "" {
			continue
		}
		out = append(out, strings.TrimSpace(u+" "+clip(strings.Join(strings.Fields(it.Caption), " "), 160)))
	}
	return out, nil
}

// Health calls GET /users/me: live when the token is accepted.
func (a httpApify) Health(ctx context.Context) platform.ServiceHealth {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var me struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := a.do(ctx, http.MethodGet, "/users/me", nil, &me); err != nil {
		return platform.ServiceHealth{State: platform.StateError, Detail: platform.AsError(err).Message}
	}
	if me.Data.ID == "" {
		return platform.ServiceHealth{State: platform.StateError, Detail: "Apify answered without an account."}
	}
	return platform.ServiceHealth{State: platform.StateLive, Detail: "Token accepted."}
}

// registerLiveHealth replaces the placeholders' key_saved stand-ins for
// Zernio and Apify with real checks when their live clients are in use.
func (s *Service) registerLiveHealth() {
	if z, ok := s.zernioReal.(httpZernio); ok {
		c := &cachedHealth{check: z.Health, now: s.d.Now}
		s.d.Services.Register("zernio", "Zernio", c.get)
	}
	if a, ok := s.apifyReal.(httpApify); ok {
		c := &cachedHealth{check: a.Health, now: s.d.Now}
		s.d.Services.Register("apify", "Apify", c.get)
	}
}
