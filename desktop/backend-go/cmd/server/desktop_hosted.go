//go:build fos_hosted

package main

// The hosted build serves no BusinessOS desktop (W13-34).

import (
	"context"
	"net/http"
)

type desktopListener struct{}

func startDesktop(http.Handler) desktopListener { return desktopListener{} }

func (desktopListener) Shutdown(context.Context) {}
