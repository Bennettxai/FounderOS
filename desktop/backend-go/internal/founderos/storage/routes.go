package storage

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

type depsKey struct{}

// Attach puts s on d for other packages (storage.From).
func Attach(d *platform.Deps, s *Store) { d.Provide(depsKey{}, s) }

// From returns the Store attached to d, or nil when storage isn't set up.
func From(d *platform.Deps) *Store {
	v, ok := d.Lookup(depsKey{})
	if !ok {
		return nil
	}
	s, _ := v.(*Store)
	return s
}

// Register mounts GET and HEAD /api/v1/fos/media/:token. It is a signed
// route: the token is the capability, so it needs no session or workspace
// header (a <video> element can send neither).
func Register(_ *gin.RouterGroup, d *platform.Deps) {
	h := &handlers{d: d}
	d.Routes.HandleSigned(http.MethodGet, "/media/:token", h.media)
	d.Routes.HandleSigned(http.MethodHead, "/media/:token", h.media)
}

type handlers struct{ d *platform.Deps }

func (h *handlers) media(c *gin.Context) {
	// W01-SEC-11c (research 06 F-27): the link is a capability, so no
	// answer to it, file or error, may pass it on as a Referer.
	c.Header("Referrer-Policy", "no-referrer")
	st := From(h.d)
	if st == nil {
		platform.Fail(c, platform.NotConfigured("Media storage", "/settings"))
		return
	}
	key, exp, err := st.Verify(c.Param("token"))
	if err != nil {
		platform.Fail(c, apiError(err))
		return
	}
	ctx := c.Request.Context()
	obj, err := st.Stat(ctx, key)
	if err != nil {
		platform.Fail(c, apiError(err))
		return
	}
	rng, err := ParseRange(c.GetHeader("Range"), obj.Size)
	if errors.Is(err, ErrRangeNotSatisfy) {
		c.Header("Content-Range", fmt.Sprintf("bytes */%d", obj.Size))
		platform.Fail(c, &platform.Error{Status: http.StatusRequestedRangeNotSatisfiable,
			Code: "range_not_satisfiable", Message: "That byte range is outside the file."})
		return
	}
	rc, obj, err := st.Get(ctx, key, rng)
	if err != nil {
		platform.Fail(c, apiError(err))
		return
	}
	defer rc.Close()

	w := c.Writer
	hd := w.Header()
	ct := obj.ContentType
	if risky(ct) {
		// Never render user HTML, SVG or XML on the API origin.
		ct = "application/octet-stream"
		hd.Set("Content-Disposition", "attachment")
	}
	hd.Set("Content-Type", ct)
	hd.Set("Accept-Ranges", "bytes")
	hd.Set("X-Content-Type-Options", "nosniff")
	hd.Set("Content-Security-Policy", "default-src 'none'; sandbox")
	hd.Set("Cache-Control", fmt.Sprintf("private, max-age=%d", max(0, int(time.Until(exp).Seconds()))))
	hd.Set("Last-Modified", obj.ModTime.UTC().Format(http.TimeFormat))
	status := http.StatusOK
	length := obj.Size
	if rng != nil {
		status = http.StatusPartialContent
		length = rng.Len()
		hd.Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", rng.Start, rng.End, obj.Size))
	}
	hd.Set("Content-Length", strconv.FormatInt(length, 10))
	w.WriteHeader(status)
	if c.Request.Method == http.MethodHead {
		return
	}
	_, _ = io.Copy(w, rc)
}

func risky(ct string) bool {
	ct = strings.ToLower(ct)
	return strings.Contains(ct, "html") || strings.Contains(ct, "svg") || strings.Contains(ct, "xml") ||
		strings.Contains(ct, "javascript")
}

// ParseRange reads a single "bytes=" range against size. No header, a
// malformed header or a multi-range request returns nil (serve the whole
// file, as RFC 9110 allows). A well-formed range outside the file returns
// ErrRangeNotSatisfy (416).
func ParseRange(h string, size int64) (*Range, error) {
	h = strings.TrimSpace(h)
	spec, ok := strings.CutPrefix(h, "bytes=")
	if !ok || strings.Contains(spec, ",") {
		return nil, nil
	}
	a, b, ok := strings.Cut(strings.TrimSpace(spec), "-")
	if !ok {
		return nil, nil
	}
	a, b = strings.TrimSpace(a), strings.TrimSpace(b)
	switch {
	case a == "" && b == "": // "bytes=-"
		return nil, nil
	case a == "": // suffix: last N bytes
		n, err := strconv.ParseInt(b, 10, 64)
		if err != nil || n < 0 {
			return nil, nil
		}
		if n == 0 || size == 0 {
			return nil, ErrRangeNotSatisfy
		}
		if n > size {
			n = size
		}
		return &Range{Start: size - n, End: size - 1}, nil
	default:
		start, err := strconv.ParseInt(a, 10, 64)
		if err != nil || start < 0 {
			return nil, nil
		}
		end := size - 1
		if b != "" {
			e, err := strconv.ParseInt(b, 10, 64)
			if err != nil || e < start {
				return nil, nil
			}
			if e < end {
				end = e
			}
		}
		if start >= size {
			return nil, ErrRangeNotSatisfy
		}
		return &Range{Start: start, End: end}, nil
	}
}

// RedactLogPath replaces a media link's token in p with REDACTED, for access
// logs (W01-SEC-11c): platform.RedactLogPath, named here for callers that
// think in media links.
func RedactLogPath(p string) string { return platform.RedactLogPath(p) }
