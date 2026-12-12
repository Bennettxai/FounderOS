package studio

import (
	"context"
	"encoding/json"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// The GladOS import's runs, read back for admins (W09-50, W09 §8): the
// Library header names the last applied run with its counts and report.
// The importer itself is cmd/fos-import-glados (studio/importglados).

// ImportRun is one fos_import_runs row in a list.
type ImportRun struct {
	ID         uuid.UUID       `json:"id"`
	Source     string          `json:"source" enum:"glados"`
	Mode       string          `json:"mode" enum:"dry,apply"`
	Counts     json.RawMessage `json:"counts"`
	StartedAt  time.Time       `json:"started_at"`
	FinishedAt *time.Time      `json:"finished_at"`
}

// ImportRunDetail is one run with its options and report.
type ImportRunDetail struct {
	ImportRun
	SourceSHA256 string          `json:"source_sha256"`
	Options      json.RawMessage `json:"options"`
	Report       json.RawMessage `json:"report"`
}

const importRunCols = `id, source, mode, counts, started_at, finished_at`

func (s *Service) hImports(c *gin.Context) {
	var v []ImportRun
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = all[ImportRun](ctx, tx, `SELECT `+importRunCols+` FROM fos_import_runs ORDER BY started_at DESC LIMIT 50`)
		return err
	})
	out(c, 200, List[ImportRun]{Items: v}, err)
}

func (s *Service) hImport(c *gin.Context) {
	id, _ := pid(c, "id")
	var v ImportRunDetail
	err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		v, err = one[ImportRunDetail](ctx, tx, `SELECT `+importRunCols+`, source_sha256, options, report FROM fos_import_runs WHERE id = $1`, id)
		return err
	})
	out(c, 200, v, err)
}
