package phone_test

import (
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	mw "github.com/rhl/businessos-backend/internal/middleware"
)

func middleware(t *testing.T, owner *pgxpool.Pool) gin.HandlerFunc {
	return mw.AuthMiddleware(fostest.UpstreamFor(t, owner))
}
