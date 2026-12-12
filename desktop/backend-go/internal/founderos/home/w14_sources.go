package home

import (
	"context"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Source returns d's Home source name (the Src* constants) when it is
// registered and its module is on in ctx's workspace: the same rule GET
// /home applies. W14's phone glance (internal/founderos/phone) reads the
// sources Home reads, so the phone and Home never disagree.
func Source[T any](ctx context.Context, d *platform.Deps, name string) (T, bool) {
	var zero T
	v, module, ok := get[T](sourcesOf(d).snapshot(), name)
	if !ok {
		return zero, false
	}
	if module != "" && d.DB != nil {
		if off, err := d.DisabledModules(ctx); err != nil || off[module] {
			return zero, false
		}
	}
	return v, true
}
