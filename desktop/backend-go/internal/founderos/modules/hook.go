package modules

import (
	"encoding/json"

	"github.com/rhl/businessos-backend/internal/founderos/canvassync"
)

// hook is P's side of M's op validator (canvassync.Modules, CR40): every
// win.create of a reserved kind is refused, and a module window's ref and
// props.path are checked against the registry (§4.2, §6.3).
type hook struct{ r *Registry }

func (h hook) Reserved(kind string) bool { return Reserved(kind) }

func (h hook) ValidateWindow(ref *canvassync.Ref, props json.RawMessage) error {
	if ref == nil {
		return invalid("A module window needs a ref.")
	}
	return h.r.ValidateWindow(Ref{Type: ref.Type, ID: ref.ID}, props)
}

// Hook is the registry as canvassync.Modules.
func (r *Registry) Hook() canvassync.Modules { return hook{r: r} }
