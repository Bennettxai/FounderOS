package fixtures

import (
	"os"
	"os/exec"
)

func inherits() {
	cmd := exec.Command("npm", "install")
	// ruleid: fos-go-exec-inherits-env
	cmd.Env = append(os.Environ(), "NODE_ENV=production")
	_ = cmd.Run()

	other := exec.Command("pip", "install")
	// ruleid: fos-go-exec-inherits-env
	other.Env = os.Environ()
	_ = other.Run()
}

func explicit() {
	cmd := exec.Command("npm", "install")
	// ok: fos-go-exec-inherits-env
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=/tmp/build"}
	_ = cmd.Run()
}
