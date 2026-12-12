//go:build !fos_hosted

package main

// FounderOS W13 (§4.1, master §3.1): the BusinessOS desktop's listener on
// SERVER_HOST:FOS_DESKTOP_PORT, beside the API, on the same router. Off when
// FOS_DESKTOP_DIR holds no build. The hosted build has none (desktop_hosted.go).

import (
	"context"
	"net/http"
	"os"

	"github.com/rhl/businessos-backend/internal/founderos/desktophost"
)

type desktopListener struct{ s *desktophost.Server }

func startDesktop(api http.Handler) desktopListener {
	return desktopListener{s: desktophost.StartFromEnv(os.Getenv, api)}
}

func (d desktopListener) Shutdown(ctx context.Context) {
	if d.s != nil {
		_ = d.s.Shutdown(ctx)
	}
}
