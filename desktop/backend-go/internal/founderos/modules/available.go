package modules

import (
	"context"

	"github.com/rhl/businessos-backend/internal/founderos/connections"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// Available is the K8 available value of m for the caller (§4.2), never
// guessed by the client: reserved for a reserved kind or another publisher;
// needs_setup when any connection slug in x_fos.setup isn't usable in M10's
// connection state (the same test Home's cards use for Not configured);
// else yes.
func Available(ctx context.Context, d *platform.Deps, m Manifest) string {
	if m.Publisher != Publisher || m.Available == "reserved" {
		return "reserved"
	}
	if m.XFOS == nil || len(m.XFOS.Setup) == 0 {
		return "yes"
	}
	conn := connections.From(d)
	if conn == nil {
		return "needs_setup"
	}
	for _, slug := range m.XFOS.Setup {
		st, err := conn.Status(ctx, slug)
		if err != nil || !st.Usable {
			return "needs_setup"
		}
	}
	return "yes"
}

// Visible returns the manifests the caller's workspace shows, in drawer
// order, with x_fos stripped and available computed: modules switched off
// in fos_modules (Settings → Modules) are left out, as the 2.1 sidebar does.
func Visible(ctx context.Context, d *platform.Deps, r *Registry) ([]Manifest, error) {
	off, err := d.DisabledModules(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]Manifest, 0, len(r.list))
	for _, m := range r.list {
		if off[m.FosModule()] {
			continue
		}
		out = append(out, m.Served(Available(ctx, d, m)))
	}
	return out, nil
}

// visibleIDs is the set of module ids the caller's workspace shows.
func visibleIDs(ctx context.Context, d *platform.Deps, r *Registry) (map[string]bool, error) {
	off, err := d.DisabledModules(ctx)
	if err != nil {
		return nil, err
	}
	ids := map[string]bool{}
	for _, m := range r.list {
		if !off[m.FosModule()] {
			ids[m.ID] = true
		}
	}
	return ids, nil
}
