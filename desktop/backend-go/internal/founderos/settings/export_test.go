package settings

import (
	"github.com/gin-gonic/gin"
)

// SetPublicRateLimit swaps the public routes' limiter (tests send many
// requests from one address).
func SetPublicRateLimit(f func() gin.HandlerFunc) { publicRateLimit = f }

// SetEnv swaps the service's env lookup.
func (s *Service) SetEnv(f func(string) string) { s.env = f }

// ParseToken exposes the invite token parser.
func ParseToken(t string) (ws, hash any, ok bool) {
	w, h, ok := parseInviteToken(t)
	return w, h, ok
}
