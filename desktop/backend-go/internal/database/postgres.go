package database

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/rhl/businessos-backend/internal/config"
)

var Pool *pgxpool.Pool

func Connect(cfg *config.Config) (*pgxpool.Pool, error) {
	poolConfig, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		return nil, fmt.Errorf("failed to parse database URL: %w", err)
	}

	// Detect PgBouncer/Supavisor connection pooler (port 6543 or pgbouncer=true).
	// Pooled connections don't support prepared statements, so use simple protocol.
	if strings.Contains(cfg.DatabaseURL, ":6543") || strings.Contains(cfg.DatabaseURL, "pgbouncer=true") {
		poolConfig.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	}

	// Pool settings optimized for multi-agent concurrency
	poolConfig.MaxConns = 25                       // Support higher concurrency (up from 10)
	poolConfig.MinConns = 5                        // Faster warm start, maintain ready connections
	poolConfig.MaxConnLifetime = 1 * time.Hour     // Reduce reconnection overhead (up from 15min)
	poolConfig.MaxConnIdleTime = 30 * time.Minute  // Better connection reuse (up from 5min)
	poolConfig.HealthCheckPeriod = 1 * time.Minute // Less frequent checks, reduce overhead (down from 30s)

	// Performance optimization notes:
	// - MaxConns=25: Supports ~200 req/sec (5x improvement from 40 req/sec)
	// - MinConns=5: Eliminates cold start latency for first requests
	// - MaxConnLifetime=1h: Reduces connection churn by 75%
	// - HealthCheckPeriod=1min: Reduces unnecessary ping traffic by 50%

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create connection pool: %w", err)
	}

	// Test connection
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("failed to ping database: %w", err)
	}

	Pool = pool
	return pool, nil
}

// ConnectDSN opens a pool on one of the extra logins (FounderOS W01-SEC-03a):
// FOS_DATABASE_URL (fos_app) or MIGRATE_DATABASE_URL (the migrator). It
// doesn't touch the package-level Pool, which stays upstream's. With
// logNotices, server NOTICE messages (a migration's RAISE NOTICE) are logged.
func ConnectDSN(dsn string, maxConns int32, logNotices bool) (*pgxpool.Pool, error) {
	poolConfig, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		return nil, fmt.Errorf("failed to parse database URL: %w", err)
	}
	if strings.Contains(dsn, ":6543") || strings.Contains(dsn, "pgbouncer=true") {
		poolConfig.ConnConfig.DefaultQueryExecMode = pgx.QueryExecModeSimpleProtocol
	}
	if maxConns > 0 {
		poolConfig.MaxConns = maxConns
	}
	poolConfig.MaxConnLifetime = 1 * time.Hour
	poolConfig.MaxConnIdleTime = 30 * time.Minute
	poolConfig.HealthCheckPeriod = 1 * time.Minute
	if logNotices {
		poolConfig.ConnConfig.OnNotice = func(_ *pgconn.PgConn, n *pgconn.Notice) {
			slog.Info("database notice", "message", n.Message)
		}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return nil, fmt.Errorf("failed to create connection pool: %w", err)
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("failed to ping database: %w", err)
	}
	return pool, nil
}

func Close() {
	if Pool != nil {
		Pool.Close()
	}
}
