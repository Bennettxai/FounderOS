package platform

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

type Routes struct{ session *gin.RouterGroup }

type RouteOpt struct{ Role string }

func (rs *Routes) Handle(g *gin.RouterGroup, method, rel string, o RouteOpt, h ...gin.HandlerFunc) {
	// ok: fos-go-route-outside-registry
	g.Handle(method, rel, h...)
}

func register(rs *Routes, g *gin.RouterGroup, list gin.HandlerFunc) {
	// ruleid: fos-go-route-outside-registry
	g.GET("/threads", list)
	// ok: fos-go-route-outside-registry
	rs.Handle(g, http.MethodGet, "/threads", RouteOpt{Role: "member"}, list)
}
