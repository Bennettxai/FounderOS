package fixtures

import (
	"fmt"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

type h struct{ pool *pgxpool.Pool }

func (s *h) list(c *gin.Context) {
	ctx := c.Request.Context()
	sortBy := c.DefaultQuery("sort_by", "created_at")
	q := fmt.Sprintf("SELECT id FROM jobs ORDER BY %s", sortBy)
	// ruleid: fos-go-sql-built-from-request
	rows, _ := s.pool.Query(ctx, q)
	defer rows.Close()
}

func (s *h) del(c *gin.Context) {
	table := c.Param("table")
	// ruleid: fos-go-sql-built-from-request
	_, _ = s.pool.Exec(c.Request.Context(), "DELETE FROM "+table+" WHERE id = $1", c.Param("id"))
}

func (s *h) get(c *gin.Context) {
	ctx := c.Request.Context()
	id := c.Param("id")
	// ok: fos-go-sql-built-from-request
	row := s.pool.QueryRow(ctx, "SELECT name FROM jobs WHERE id = $1 AND user_id = $2", id, c.GetString("user_id"))
	_ = row
	// ok: fos-go-sql-built-from-request
	status := c.Query("status")
	_ = status
	limit := 50
	// ok: fos-go-sql-built-from-request
	_, _ = s.pool.Query(ctx, fmt.Sprintf("SELECT id FROM jobs WHERE owner = $1 LIMIT $%d", 2), id, limit)
}
