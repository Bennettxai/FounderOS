package handlers

import (
	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Handlers struct{ pool *pgxpool.Pool }

func (h *Handlers) GetContacts(c *gin.Context) {
	ctx := c.Request.Context()
	// ruleid: fos-go-handler-sql-unscoped
	rows, _ := h.pool.Query(ctx, "SELECT name, email FROM contacts WHERE company_id = $1", c.Param("id"))
	defer rows.Close()
}

func (h *Handlers) GetOwnContacts(c *gin.Context) {
	ctx := c.Request.Context()
	uid := c.GetString("uid")
	// ok: fos-go-handler-sql-unscoped
	rows, _ := h.pool.Query(ctx, "SELECT name FROM contacts WHERE company_id = $1 AND user_id = $2", c.Param("id"), uid)
	defer rows.Close()
	// ok: fos-go-handler-sql-unscoped
	_, _ = h.pool.Exec(ctx, "DELETE FROM contacts WHERE id = $1 AND workspace_id = $2", c.Param("id"), c.GetString("ws"))
}
