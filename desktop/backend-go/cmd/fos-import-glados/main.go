// Command fos-import-glados imports Brody's GladOS Studio library into a
// FounderOS workspace (W09 §7, D12, D21): read only from a .backup snapshot,
// idempotent with fixed ids, and a dry run unless given --apply. The
// runbook is docs/founderos/IMPORT-GLADOS.md.
//
//	fos-import-glados --sqlite .import/glados.db --library "<Content Library>" \
//	  --workspace <uuid> --as <user id> [--media copy|link|none] [--only …]
//	  [--with edits] [--set-aside-older-than 14d] [--prefer founderos|source]
//	  [--report out.json] [--apply]
//
// It logs in as fos_app (FOS_DATABASE_URL) so FORCE RLS applies to every
// write; a login that bypasses RLS is refused. Exit codes: 0 done, 1 the
// run has blocking items (see the report) or failed, 2 refused or usage.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr))
}

func run(ctx context.Context, args []string, getenv func(string) string, out, errw io.Writer) int {
	o, err := importglados.ParseFlags(args, errw)
	if err != nil {
		fmt.Fprintln(errw, err)
		return 2
	}
	url := strings.TrimSpace(getenv("FOS_DATABASE_URL"))
	if url == "" {
		fmt.Fprintln(errw, "fos-import-glados: set FOS_DATABASE_URL to the fos_app login (the server's FounderOS pool), so FORCE RLS applies to every write")
		return 2
	}
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		fmt.Fprintln(errw, "fos-import-glados: connect:", err)
		return 1
	}
	defer pool.Close()
	var bypass bool
	if err := pool.QueryRow(ctx, `SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user`).Scan(&bypass); err != nil {
		fmt.Fprintln(errw, "fos-import-glados: check the login:", err)
		return 1
	}
	if bypass {
		fmt.Fprintln(errw, "fos-import-glados: refused: the FOS_DATABASE_URL login bypasses row-level security; use the fos_app login")
		return 2
	}
	cfg := platform.ConfigFrom(getenv)
	d := founderos.Build(cfg, pool, nil)
	rep, err := importglados.Run(ctx, d, o)
	if rep != nil && rep.RunID != "" {
		if md, werr := rep.Write(o.Report); werr != nil {
			fmt.Fprintln(errw, "fos-import-glados: writing the report:", werr)
		} else if md != "" {
			fmt.Fprintf(out, "Report: %s and %s\n", o.Report, md)
		}
		fmt.Fprint(out, rep.Markdown())
	}
	switch {
	case errors.Is(err, importglados.ErrRefused), errors.Is(err, importglados.ErrUsage):
		fmt.Fprintln(errw, "fos-import-glados:", err)
		return 2
	case err != nil:
		fmt.Fprintln(errw, "fos-import-glados:", err)
		return 1
	}
	if o.Apply {
		fmt.Fprintf(out, "\nApplied. Once you're happy with the Library, delete the snapshot: rm %q\n", o.SQLite)
	} else {
		fmt.Fprintln(out, "\nDry run: nothing was written but the run row. Read the report, then run the same command with --apply.")
	}
	if rep.Blocked() {
		return 1
	}
	return 0
}
