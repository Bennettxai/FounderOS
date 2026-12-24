package studio

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// zernioBaseURL is the Zernio API v2; ZERNIO_API_URL overrides it.
const zernioBaseURL = "https://api.zernio.com/v2"

// zernioUploadTimeout covers one whole video PUT, far longer than an API
// call. It stays under MemberClaimStale: a claim outlives its own upload.
const zernioUploadTimeout = 12 * time.Minute

// zernioAnswerGrace is how long making a post can take, retried calls
// included; after it, a run with no answer goes looking for its post.
const zernioAnswerGrace = 5 * time.Minute

// httpZernio is the live client, on the Zernio API v2 (docs.zernio.com).
type httpZernio struct {
	key, base string
	hc        *http.Client // API calls
	upload    *http.Client // the presigned PUT
}

func newHTTPZernio(key string) httpZernio {
	base := firstNonEmpty(os.Getenv("ZERNIO_API_URL"), zernioBaseURL)
	return httpZernio{key: key, base: strings.TrimRight(base, "/"),
		hc: platform.OutboundClient("zernio", 60*time.Second), upload: platform.OutboundClient("zernio", zernioUploadTimeout)}
}

// zernioError is an answer Zernio refused with.
type zernioError struct {
	Call    string
	Status  int
	Code    string
	Message string
}

func (e *zernioError) Error() string { return fmt.Sprintf("%s: %d %s", e.Call, e.Status, e.Message) }

// zernioRefused reports whether Zernio answered no. Without an answer, or
// with a rate limit, a 5xx or the same request still in flight, what became
// of the request isn't known.
func zernioRefused(err error) bool {
	var ze *zernioError
	return errors.As(err, &ze) && ze.Status < 500 && ze.Status != http.StatusRequestTimeout && ze.Status != http.StatusTooManyRequests && ze.Code != "idempotency_conflict"
}

// zernioLocked reports whether Zernio can't be read until someone fixes the
// connection: a refused key, or none.
func zernioLocked(err error) bool {
	var ze *zernioError
	if errors.As(err, &ze) {
		return ze.Status == http.StatusUnauthorized || ze.Status == http.StatusPaymentRequired || ze.Status == http.StatusForbidden
	}
	return err != nil && platform.AsError(err).Code == "not_configured"
}

// mayBeLiveRe matches the failures where the platform may have published the
// post anyway. Zernio says so only in the message.
var mayBeLiveRe = regexp.MustCompile(`(?i)^probably published|: probably published|may have been published|may (already|still) (be (live|on your)|appear)|in case the post went live|could not confirm|outcome is uncertain|timeout waiting for platform response|never (finished|completed)|did not confirm whether|reports this container as published|already has a publish attempt|may still go up|upload timed out|no post id returned|did not return a post id|submitted but post not found`)

// zernioGone reports whether Zernio no longer has the post. A refused key
// says nothing about a post, so it isn't this.
func zernioGone(err error) bool {
	var ze *zernioError
	return errors.As(err, &ze) && ze.Status == http.StatusNotFound
}

// postGone is the failure of a post Zernio no longer has: deleted there, or
// made with another workspace's key.
func postGone(err error) error {
	return platform.UpstreamFailed("Zernio", fmt.Errorf("it no longer has this post, which may already be live: %s", platform.AsError(err).Message))
}

// State is key_saved; the live answer is the registered health check
// (GET /accounts), which zernioLive reads.
func (z httpZernio) State(context.Context) string { return string(platform.StateKeySaved) }

func (z httpZernio) do(ctx context.Context, method, path string, body any, hdr map[string]string, out any) error {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(jsonOf(body))
	}
	req, err := http.NewRequestWithContext(ctx, method, z.base+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+z.key)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	call := method + " " + strings.SplitN(path, "?", 2)[0]
	res, err := z.hc.Do(req)
	if err != nil {
		return platform.UpstreamFailed("Zernio", err)
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if res.StatusCode >= 300 {
		var refused struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(b, &refused)
		return platform.UpstreamFailed("Zernio", &zernioError{Call: call, Status: res.StatusCode, Code: refused.Error.Code, Message: clip(firstNonEmpty(refused.Error.Message, string(b)), 300)})
	}
	if err == nil && out != nil {
		err = json.Unmarshal(b, out)
	}
	if err != nil {
		return platform.UpstreamFailed("Zernio", fmt.Errorf("%s: %w", call, err))
	}
	return nil
}

type zernioAccountRow struct {
	ID                string `json:"id"`
	Platform          string `json:"platform"`
	Username          string `json:"username"`
	DisplayName       string `json:"displayName"`
	IsEnabled         *bool  `json:"isEnabled"`
	NeedsReconnection bool   `json:"needsReconnection"`
	CreatedAt         string `json:"createdAt"`
}

func (a zernioAccountRow) name() string {
	if a.Platform == "instagram" && a.Username != "" {
		return "@" + strings.TrimPrefix(a.Username, "@")
	}
	return firstNonEmpty(a.DisplayName, a.Username, a.ID)
}

// Accounts is the account Studio posts to on each platform. A workspace with
// several on one platform gets the one connected first, so connecting another
// never moves where posts go; one that needs reconnecting comes last.
func (z httpZernio) Accounts(ctx context.Context) (map[string]ZernioAccount, error) {
	rows := []zernioAccountRow{}
	q := url.Values{"platform": {"instagram,facebook"}, "status": {"connected"}, "limit": {"100"}}
	for {
		var page struct {
			Data       []zernioAccountRow `json:"data"`
			Pagination struct {
				NextCursor string `json:"nextCursor"`
				HasMore    bool   `json:"hasMore"`
			} `json:"pagination"`
		}
		if err := z.do(ctx, http.MethodGet, "/accounts?"+q.Encode(), nil, nil, &page); err != nil {
			return nil, err
		}
		for _, a := range page.Data {
			if a.IsEnabled == nil || *a.IsEnabled {
				rows = append(rows, a)
			}
		}
		if !page.Pagination.HasMore || page.Pagination.NextCursor == "" {
			break
		}
		q.Set("cursor", page.Pagination.NextCursor)
	}
	sort.Slice(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		if a.NeedsReconnection != b.NeedsReconnection {
			return b.NeedsReconnection
		}
		if a.CreatedAt != b.CreatedAt {
			return a.CreatedAt < b.CreatedAt
		}
		return a.ID < b.ID
	})
	out := map[string]ZernioAccount{}
	for _, a := range rows {
		if _, ok := out[a.Platform]; !ok {
			out[a.Platform] = ZernioAccount{ID: a.ID, Name: a.name()}
		}
	}
	return out, nil
}

// Upload asks for a presigned URL, PUTs the bytes and confirms them.
func (z httpZernio) Upload(ctx context.Context, f ZernioFile) (string, error) {
	var up struct {
		ID        string `json:"id"`
		UploadURL string `json:"uploadUrl"`
	}
	if err := z.do(ctx, http.MethodPost, "/media/uploads", map[string]any{"filename": f.Name, "contentType": f.ContentType, "size": f.Size},
		map[string]string{"Idempotency-Key": uuid.NewString()}, &up); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, up.UploadURL, f.Body)
	if err != nil {
		return "", platform.UpstreamFailed("Zernio upload", errors.New("the upload address isn't readable"))
	}
	req.ContentLength = f.Size
	req.Header.Set("Content-Type", f.ContentType)
	res, err := z.upload.Do(req)
	if err != nil {
		// The presigned address is a credential: keep the cause, drop the URL.
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return "", platform.UpstreamFailed("Zernio upload", err)
	}
	res.Body.Close()
	if res.StatusCode >= 300 {
		return "", platform.UpstreamFailed("Zernio upload", &zernioError{Call: "PUT", Status: res.StatusCode, Message: http.StatusText(res.StatusCode)})
	}
	var done struct {
		URL string `json:"url"`
	}
	err = z.do(ctx, http.MethodPost, "/media/uploads/"+url.PathEscape(up.ID)+"/complete", nil, nil, &done)
	return done.URL, err
}

type zernioMedia struct {
	Type string `json:"type"`
	URL  string `json:"url"`
}

type zernioTarget struct {
	Platform  string `json:"platform"`
	AccountID string `json:"accountId"`
}

type zernioPostBody struct {
	Content      string         `json:"content"`
	MediaItems   []zernioMedia  `json:"mediaItems"`
	Platforms    []zernioTarget `json:"platforms"`
	ExternalID   string         `json:"externalId"`
	PublishNow   bool           `json:"publishNow,omitempty"`
	ScheduledFor string         `json:"scheduledFor,omitempty"`
	Timezone     string         `json:"timezone,omitempty"`
}

// CreatePost makes the post once. key goes with it as its externalId, so a
// post whose answer never arrived is found again, however late the retry. The
// Idempotency-Key covers the body too: Zernio refuses one key with two bodies.
func (z httpZernio) CreatePost(ctx context.Context, key string, p ZernioPostInput) (string, error) {
	if id, err := z.FindPost(ctx, key); err != nil || id != "" {
		return id, err
	}
	body := zernioPostBody{Content: p.Caption, MediaItems: []zernioMedia{{Type: "video", URL: p.MediaURL}}, ExternalID: key,
		PublishNow: p.ScheduledFor == "", ScheduledFor: p.ScheduledFor, Timezone: p.Timezone}
	for _, name := range p.Platforms {
		body.Platforms = append(body.Platforms, zernioTarget{Platform: name, AccountID: p.Accounts[name]})
	}
	sum := sha256.Sum256(jsonOf(body))
	var out struct {
		ID string `json:"id"`
	}
	err := z.do(ctx, http.MethodPost, "/posts", body, map[string]string{"Idempotency-Key": key + ":" + hex.EncodeToString(sum[:8])}, &out)
	return out.ID, err
}

// FindPost is the newest post made for key, however it went. One deleted from
// Zernio but left on its platforms (hidden) counts.
func (z httpZernio) FindPost(ctx context.Context, key string) (string, error) {
	var page struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	q := url.Values{"externalId": {key}, "includeHidden": {"true"}, "sort": {"created-desc"}, "limit": {"1"}}
	if err := z.do(ctx, http.MethodGet, "/posts?"+q.Encode(), nil, nil, &page); err != nil || len(page.Data) == 0 {
		return "", err
	}
	return page.Data[0].ID, nil
}

// GetPost is GET /posts/:id.
func (z httpZernio) GetPost(ctx context.Context, id string) (ZernioPostState, error) {
	var raw struct {
		ID        string `json:"id"`
		Status    string `json:"status"`
		Platforms []struct {
			Platform string `json:"platform"`
			Status   string `json:"status"`
			URL      string `json:"platformPostUrl"`
			Error    *struct {
				Message string `json:"message"`
			} `json:"error"`
		} `json:"platforms"`
	}
	if err := z.do(ctx, http.MethodGet, "/posts/"+url.PathEscape(id), nil, nil, &raw); err != nil {
		return ZernioPostState{}, err
	}
	out := ZernioPostState{ID: raw.ID, Status: raw.Status, Legs: map[string]ZernioLeg{}}
	for _, p := range raw.Platforms {
		leg := ZernioLeg{Status: p.Status, URL: p.URL}
		if p.Error != nil {
			leg.Error = p.Error.Message
		}
		out.Legs[p.Platform] = leg
	}
	return out, nil
}

// RetryPost sends a failed post again, only where it isn't up yet.
func (z httpZernio) RetryPost(ctx context.Context, id string) error {
	return z.do(ctx, http.MethodPost, "/posts/"+url.PathEscape(id)+"/retries", map[string]any{}, nil, nil)
}
