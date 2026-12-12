package fixtures

import (
	"os/exec"
	"strconv"

	"github.com/gin-gonic/gin"
)

func runScript(c *gin.Context) {
	script := c.Query("script")
	// ruleid: fos-go-exec-request-input
	_ = exec.Command("npm", "run", script).Run()
}

func runBody(c *gin.Context) {
	var body struct{ Args []string }
	if err := c.ShouldBindJSON(&body); err != nil {
		return
	}
	// ruleid: fos-go-exec-request-input
	_ = exec.CommandContext(c.Request.Context(), "git", body.Args...).Run()
}

func runFixed(c *gin.Context) {
	n, err := strconv.Atoi(c.Query("n"))
	if err != nil {
		return
	}
	_ = n
	// ok: fos-go-exec-request-input
	_ = exec.Command("sysctl", "-n", "hw.memsize").Run()
}
