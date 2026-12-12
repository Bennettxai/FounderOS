package fixtures

import (
	"net/http"
	"os"
	"path/filepath"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
)

func download(c *gin.Context) {
	p := c.Query("path")
	// ruleid: fos-go-file-request-path
	c.File(filepath.Join("/srv/files", p))
}

func readBody(c *gin.Context) {
	var req struct{ Path string }
	_ = c.ShouldBindJSON(&req)
	// ruleid: fos-go-file-request-path
	data, _ := os.ReadFile(req.Path)
	_ = data
}

func serve(w http.ResponseWriter, r *http.Request) {
	// ruleid: fos-go-file-request-path
	http.ServeFile(w, r, r.URL.Query().Get("f"))
}

func byID(c *gin.Context) {
	id, err := uuid.Parse(c.Param("id"))
	if err != nil {
		return
	}
	// ok: fos-go-file-request-path
	c.File(filepath.Join("/srv/files", id.String()))
}
