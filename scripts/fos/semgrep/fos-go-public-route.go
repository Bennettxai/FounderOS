package settings

import "net/http"

func register(d deps) {
	// ruleid: fos-go-public-route
	d.Routes.HandlePublic(http.MethodPost, "/invites/peek", false, opt, h.peek)
	// ruleid: fos-go-public-route
	d.Routes.HandleSigned(http.MethodGet, "/media/:token", h.media)
	// ok: fos-go-public-route
	d.Routes.HandlePublic(http.MethodPost, "/invites/redeem", true, opt, h.redeem)
	// ok: fos-go-public-route
	d.Routes.Handle(d.Routes.Session(), http.MethodGet, "/invites", opt, h.list)
}
