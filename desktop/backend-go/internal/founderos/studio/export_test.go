package studio

import "github.com/rhl/businessos-backend/internal/founderos/demo/media"

// BootCommand exposes the boot shell to the external tests.
var BootCommand = bootCommand

// ObjKey exposes the upload key builder to TestStudioKeysParse.
var ObjKey = objKey

// UseDemoPack makes DemoSeed use p (nil: the fixture media) until the
// returned func restores the default (TestDemoMediaFromManifest).
func UseDemoPack(p *media.Pack) func() {
	old := demoPack
	demoPack = func() (*media.Pack, string) {
		if p == nil {
			return nil, "a test asked for the fixture media"
		}
		return p, ""
	}
	return func() { demoPack = old }
}
