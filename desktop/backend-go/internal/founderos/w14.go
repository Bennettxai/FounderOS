package founderos

import (
	"os"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/notify"
	"github.com/rhl/businessos-backend/internal/founderos/phone"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W14 mobile (spec/v2/workstreams/W14-mobile.md): the one notifier (push
// through upstream's dispatcher, approval notices, chat reply and review
// notices) and the phone's glance. Build calls attachW14 after every module
// is attached; RegisterRoutes calls registerW14.

// attachW14 builds the notifier from upstream's VAPID variables
// (scripts/fos/dev.sh maps FOS_PWA_PUSH_* onto them). Unset keys mean push
// is off and notices are in-app only (master §8).
func attachW14(d *platform.Deps) {
	if notify.From(d) == nil {
		notify.Attach(d, notify.ConfigFrom(os.Getenv))
	}
}

// registerW14 mounts GET /fos/phone/glance and GET /fos/notifications/:id/target.
func registerW14(session *gin.RouterGroup, d *platform.Deps) {
	phone.Register(session, d)
	notify.Register(session, d)
}
