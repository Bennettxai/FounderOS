package platform

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"regexp"

	"github.com/gin-gonic/gin"
)

// Error is the §6.3 API error. Handlers return it; Fail writes it as
// {"error": {"code", "message", "detail"?, "setup"?, "ref"}}.
type Error struct {
	Status  int
	Code    string // snake_case, stable
	Message string // a plain sentence a person can act on
	Detail  any
	Setup   string // 503 not_configured: the Set up href
	// Reason is an optional machine-readable detail within Code (CONTRACTS
	// error rules, CP-M-9), for example space_full, share_reach or spend_cap.
	Reason string
	Cause  error // logged with the ref, never sent
}

func (e *Error) Error() string {
	if e.Cause != nil {
		return fmt.Sprintf("%s: %s: %v", e.Code, e.Message, e.Cause)
	}
	return e.Code + ": " + e.Message
}

func (e *Error) Unwrap() error { return e.Cause }

// WithReason returns a copy of e with reason set.
func (e *Error) WithReason(r string) *Error { c := *e; c.Reason = r; return &c }

// WithDetail returns a copy of e with detail set.
func (e *Error) WithDetail(d any) *Error { c := *e; c.Detail = d; return &c }

// Errf builds an Error.
func Errf(status int, code, format string, args ...any) *Error {
	return &Error{Status: status, Code: code, Message: fmt.Sprintf(format, args...)}
}

// Constructors for the §6.3 status table.
func BadRequest(code, msg string) *Error { return &Error{Status: 400, Code: code, Message: msg} }
func Unauthorized(code, msg string) *Error {
	return &Error{Status: 401, Code: code, Message: msg}
}
func Forbidden(code, msg string) *Error { return &Error{Status: 403, Code: code, Message: msg} }
func NotFound() *Error {
	return &Error{Status: 404, Code: "not_found", Message: "Not found."}
}
func Conflict(code, msg string) *Error { return &Error{Status: 409, Code: code, Message: msg} }
func ConfirmRequired(statement string) *Error {
	return &Error{Status: 412, Code: "confirm_required", Message: statement}
}
func ProviderRefused(code, msg string) *Error {
	return &Error{Status: 422, Code: code, Message: msg}
}
func RateLimited(msg string) *Error { return &Error{Status: 429, Code: "rate_limited", Message: msg} }
func UpstreamFailed(service string, err error) *Error {
	msg := service + " failed"
	if err != nil {
		msg = fmt.Sprintf("%s failed: %v", service, err)
	}
	return &Error{Status: 502, Code: "upstream_failed", Message: msg, Cause: err}
}
func NotConfigured(what, setup string) *Error {
	return &Error{Status: 503, Code: "not_configured", Message: what + " is not set up.", Setup: setup}
}
func Internal(err error) *Error {
	return &Error{Status: 500, Code: "internal", Message: "Something went wrong on our side.", Cause: err}
}

// AsError maps any error to an *Error (unknown errors become 500 internal).
func AsError(err error) *Error {
	var e *Error
	if errors.As(err, &e) {
		return e
	}
	return Internal(err)
}

type errorBody struct {
	Error errorPayload `json:"error"`
}

type errorPayload struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Detail  any    `json:"detail,omitempty"`
	Setup   string `json:"setup,omitempty"`
	Reason  string `json:"reason,omitempty"`
	Ref     string `json:"ref"`
}

// Fail writes err in the §6.3 shape, logs it with the request ref, and aborts.
func Fail(c *gin.Context, err error) {
	e := AsError(err)
	ref := RequestRef(c)
	level := slog.LevelInfo
	if e.Status >= 500 {
		level = slog.LevelError
	}
	slog.Log(c.Request.Context(), level, "fos api error",
		"ref", ref, "status", e.Status, "code", e.Code, "path", RedactLogPath(c.Request.URL.Path), "err", e.Error())
	c.AbortWithStatusJSON(e.Status, errorBody{Error: errorPayload{
		Code: e.Code, Message: e.Message, Detail: e.Detail, Setup: e.Setup, Reason: e.Reason, Ref: ref,
	}})
}

const refKey = "fos_ref"

var refPattern = regexp.MustCompile(`^[A-Za-z0-9._-]{8,64}$`)

// RequestRef returns the request id (X-Request-ID when sane, else generated).
func RequestRef(c *gin.Context) string {
	if v, ok := c.Get(refKey); ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	ref := c.GetHeader("X-Request-ID")
	if !refPattern.MatchString(ref) {
		var b [8]byte
		_, _ = rand.Read(b[:])
		ref = "fos_" + hex.EncodeToString(b[:])
	}
	c.Set(refKey, ref)
	return ref
}

// RefMiddleware stamps every FounderOS response with X-Request-ID.
func RefMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Header("X-Request-ID", RequestRef(c))
		c.Next()
	}
}
