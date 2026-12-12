package fixtures

import (
	"net/http"

	"github.com/gin-contrib/cors"
	"github.com/gin-gonic/gin"
)

func wide() gin.HandlerFunc {
	// ruleid: fos-go-wide-cors
	return cors.New(cors.Config{AllowOrigins: []string{"*"}, AllowCredentials: false})
}

func echo(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	// ruleid: fos-go-wide-cors
	w.Header().Set("Access-Control-Allow-Origin", origin)
}

func listed(origins []string, allowed map[string]bool) gin.HandlerFunc {
	_ = cors.New(cors.Config{
		// ok: fos-go-wide-cors
		AllowOrigins:     origins,
		AllowCredentials: true,
	})
	return func(c *gin.Context) {
		origin := c.GetHeader("Origin")
		if allowed[origin] {
			// ok: fos-go-wide-cors
			c.Header("Access-Control-Allow-Origin", origin)
		}
	}
}
