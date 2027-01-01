package main

// FounderOS W01-SEC-03a: the server's three database logins.
//
//   MIGRATE_DATABASE_URL  the migrator, the table owner: auth tables,
//                         migrations and the schema check at boot, then closed.
//   DATABASE_URL          bos_app, upstream's pool for the life of the process.
//   FOS_DATABASE_URL      fos_app, FounderOS's pool.
//
// Without MIGRATE_DATABASE_URL, migrations run on DATABASE_URL with a
// warning (TestRoleCatalog fails the gate on such a setup). Without
// FOS_DATABASE_URL a production server refuses to boot; a development
// server falls back to DATABASE_URL with a warning, which only works while
// that login can SET ROLE fos_app (the old single-login setup).

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/config"
	"github.com/rhl/businessos-backend/internal/database"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

// openMigrator is the pool migrations run on, and whether it is a separate
// pool the caller must close.
func openMigrator(cfg *config.Config, upstream *pgxpool.Pool) (*pgxpool.Pool, bool, error) {
	if strings.TrimSpace(cfg.MigrateDatabaseURL) == "" {
		slog.Warn("MIGRATE_DATABASE_URL is not set: running migrations on DATABASE_URL. Run scripts/fos/db-roles to split the logins (W01-SEC-03a)")
		return upstream, false, nil
	}
	p, err := database.ConnectDSN(cfg.MigrateDatabaseURL, 2, true)
	if err != nil {
		return nil, false, fmt.Errorf("MIGRATE_DATABASE_URL: %w", err)
	}
	return p, true, nil
}

// openFounderOSPool opens FOS_DATABASE_URL and refuses a login that could
// read past RLS.
func openFounderOSPool(ctx context.Context, cfg *config.Config, upstream *pgxpool.Pool) (*pgxpool.Pool, error) {
	if strings.TrimSpace(cfg.FOSDatabaseURL) == "" {
		if cfg.IsProduction() {
			return nil, errors.New("FOS_DATABASE_URL is not set: FounderOS must log in as fos_app in production (scripts/fos/db-roles, W01-SEC-03a)")
		}
		slog.Warn("FOS_DATABASE_URL is not set: FounderOS shares DATABASE_URL and switches role per transaction, which RESET ROLE can undo. Run scripts/fos/db-roles (W01-SEC-03a)")
		return upstream, nil
	}
	p, err := database.ConnectDSN(cfg.FOSDatabaseURL, 25, false)
	if err != nil {
		return nil, fmt.Errorf("FOS_DATABASE_URL: %w", err)
	}
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := security.CheckAppLogin(cctx, p, security.RoleApp); err != nil {
		p.Close()
		return nil, fmt.Errorf("FOS_DATABASE_URL: %w", err)
	}
	return p, nil
}

// checkUpstreamLogin: once the logins are split (MIGRATE_DATABASE_URL set),
// DATABASE_URL must be bos_app, not the owner.
func checkUpstreamLogin(ctx context.Context, cfg *config.Config, upstream *pgxpool.Pool) error {
	if strings.TrimSpace(cfg.MigrateDatabaseURL) == "" {
		return nil
	}
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := security.CheckAppLogin(cctx, upstream, security.RoleUpstream); err != nil {
		return fmt.Errorf("DATABASE_URL: %w", err)
	}
	return nil
}

// installSecurityGates installs the sign-up gate (W01-SEC-02b) and local
// operator mode (W01-SEC-07a) on FounderOS's pool.
func installSecurityGates(cfg *config.Config, fos *pgxpool.Pool, operatorSecret string) error {
	mode, err := security.ParseSignupMode(cfg.Signup)
	if err != nil {
		return err
	}
	if err := security.CheckSignupMode(mode, cfg.IsProduction()); err != nil {
		return err
	}
	security.InstallGate(security.Gate{DB: fos, Mode: mode})
	op := security.Operator{
		Secret:       strings.TrimSpace(operatorSecret),
		Production:   cfg.IsProduction(),
		LoopbackBind: security.MachineOnly(cfg.ServerHost, cfg.BindAnyOK, cfg.IsProduction()),
		DB:           fos,
	}
	security.InstallOperator(op)
	slog.Info("sign-up gate", "mode", string(mode), "operator_mode_available", op.Available())
	return nil
}
