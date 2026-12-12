package canvas

import (
	"errors"
	"log/slog"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// apiError is a CONTRACTS error: {error: {code, message, reason?}} with the
// contract's codes (not_found, forbidden, unauthenticated, conflict,
// invalid, rate_limited, gone, unavailable). A resource outside the caller's
// scope is always not_found.
type apiError struct {
	Status  int
	Code    string
	Message string
	Reason  string
	Cause   error
}

func (e *apiError) Error() string {
	if e.Cause != nil {
		return e.Code + ": " + e.Message + ": " + e.Cause.Error()
	}
	return e.Code + ": " + e.Message
}

func (e *apiError) Unwrap() error { return e.Cause }

func errNotFound() *apiError {
	return &apiError{Status: http.StatusNotFound, Code: "not_found", Message: "Not found."}
}

func errInvalid(msg string) *apiError {
	return &apiError{Status: http.StatusBadRequest, Code: "invalid", Message: msg}
}

func errConflict(reason, msg string) *apiError {
	return &apiError{Status: http.StatusConflict, Code: "conflict", Reason: reason, Message: msg}
}

func errForbidden(msg string) *apiError {
	return &apiError{Status: http.StatusForbidden, Code: "forbidden", Message: msg}
}

func errGone(msg string) *apiError {
	return &apiError{Status: http.StatusGone, Code: "gone", Message: msg}
}

func errUnavailable(reason, msg string) *apiError {
	return &apiError{Status: http.StatusServiceUnavailable, Code: "unavailable", Reason: reason, Message: msg}
}

// statusFor maps a K3 reject code to its HTTP status.
func statusFor(code string) int {
	switch code {
	case "invalid":
		return http.StatusBadRequest
	case "forbidden":
		return http.StatusForbidden
	case "not_found":
		return http.StatusNotFound
	case "conflict":
		return http.StatusConflict
	case "gone":
		return http.StatusGone
	case "rate_limited":
		return http.StatusTooManyRequests
	case "unavailable":
		return http.StatusServiceUnavailable
	case "unauthenticated":
		return http.StatusUnauthorized
	}
	return http.StatusInternalServerError
}

type errorPayload struct {
	Code    string `json:"code"`
	Message string `json:"message"`
	Reason  string `json:"reason,omitempty"`
	Ref     string `json:"ref"`
}

// fail writes err in the contract shape. Errors that aren't apiError or
// CommitError become 500 internal through platform.Fail (logged with the ref).
func fail(c *gin.Context, err error) {
	var ae *apiError
	var ce *CommitError
	switch {
	case errors.As(err, &ae):
	case errors.As(err, &ce):
		ae = &apiError{Status: statusFor(ce.Code), Code: ce.Code, Message: ce.Message, Reason: ce.Reason}
	default:
		var pe *platform.Error
		if errors.As(err, &pe) {
			platform.Fail(c, pe)
			return
		}
		platform.Fail(c, platform.Internal(err))
		return
	}
	if ae.Message == "" {
		ae.Message = http.StatusText(ae.Status)
	}
	ref := platform.RequestRef(c)
	level := slog.LevelInfo
	if ae.Status >= 500 {
		level = slog.LevelWarn
	}
	slog.Log(c.Request.Context(), level, "fos canvas api error", "ref", ref, "status", ae.Status, "code", ae.Code,
		"reason", ae.Reason, "path", platform.RedactLogPath(c.Request.URL.Path), "err", ae.Error())
	c.AbortWithStatusJSON(ae.Status, gin.H{"error": errorPayload{Code: ae.Code, Message: ae.Message, Reason: ae.Reason, Ref: ref}})
}
