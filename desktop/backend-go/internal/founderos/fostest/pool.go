package fostest

import (
	"context"
	"os"
	"strconv"

	"github.com/jackc/pgx/v5/pgxpool"
)

// testMaxConns caps every test pool (FOS_TEST_MAX_CONNS, default 4). Since
// SEC-03 each package opens an owner, an fos_app and a bos_app pool, and
// go test runs packages in parallel; uncapped pools ran the dev cluster past
// max_connections (100) and failed unrelated tests with SQLSTATE 53300.
func testMaxConns() int32 {
	if v, err := strconv.Atoi(os.Getenv("FOS_TEST_MAX_CONNS")); err == nil && v > 0 && v <= 64 {
		return int32(v)
	}
	return 4
}

// newTestPool opens a pool on url with the test connection cap.
func newTestPool(ctx context.Context, url string) (*pgxpool.Pool, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = testMaxConns()
	return pgxpool.NewWithConfig(ctx, cfg)
}
