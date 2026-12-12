package hosting

// TestMIOSARecipeDryRun is W15-00's dry run: the MIOSA recipe
// (docs/founderos/HOSTING-MIOSA.md, deploy/miosa/miosa.env.example) against
// FounderOS's MIOSA fake, in process, with no network and no spend. It checks
// the two things that make live desktops work inside a FounderOS hosted on
// MIOSA (2.0 §13.1's viewer origin and embed checks, which run for real once
// FOS_MIOSA_API_KEY exists):
//
//  1. the page's CSP lets the desktop's viewer frame in: the embed URL a
//     computer hands back is on a host FOS_CSP_FRAME_SRC allows, and a
//     foreign host isn't;
//  2. MIOSA's gateway lets the page embed it: MIOSA's documented default
//     embed origins (*.miosa.app, *.miosa.ai, miosa.ai/docs/computers/embedding,
//     read 2026-11-25) cover the deployment's static MIOSA domain, and not a
//     custom domain, which needs MIOSA's tenant config first.

import (
	"bufio"
	"context"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/miosa"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/webserve"
)

// miosaEmbedDefaults are the origins MIOSA's stream gateway allows to embed
// a desktop by default (its embedding docs); localhost:4000 is MIOSA's own
// development origin and is left out.
var miosaEmbedDefaults = []string{"https://*.miosa.app", "https://*.miosa.ai"}

// sourceAllows is a CSP host-source match for an http(s) origin: scheme,
// host (a leading *. matches one or more labels) and port.
func sourceAllows(source, rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil || u.Host == "" {
		return false
	}
	s, err := url.Parse(source)
	if err != nil || s.Host == "" || !strings.EqualFold(s.Scheme, u.Scheme) || s.Port() != u.Port() {
		return false
	}
	want, host := strings.ToLower(s.Hostname()), strings.ToLower(u.Hostname())
	if strings.HasPrefix(want, "*.") {
		suffix := want[1:]
		return strings.HasSuffix(host, suffix) && len(host) > len(suffix)
	}
	return host == want
}

func anyAllows(sources []string, rawURL string) bool {
	for _, s := range sources {
		if sourceAllows(s, rawURL) {
			return true
		}
	}
	return false
}

func miosaRecipeEnv(t *testing.T) map[string]string {
	t.Helper()
	f, err := os.Open(filepath.Join(platform.RepoRoot(), "deploy/miosa/miosa.env.example"))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	env := map[string]string{}
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, _ := strings.Cut(line, "=")
		env[k] = v
	}
	return env
}

func TestMIOSARecipeDryRun(t *testing.T) {
	env := miosaRecipeEnv(t)
	frameSrc := webserve.ParseFrameSrc(env["FOS_CSP_FRAME_SRC"])
	if len(frameSrc) == 0 {
		t.Fatal("the MIOSA recipe sets no FOS_CSP_FRAME_SRC")
	}
	csp := webserve.ContentSecurityPolicy(webserve.CSPInput{FrameSrc: frameSrc})
	var frames []string
	for _, d := range strings.Split(csp, ";") {
		if f := strings.Fields(strings.TrimSpace(d)); len(f) > 0 && f[0] == "frame-src" {
			frames = f[1:]
		}
	}
	if len(frames) == 0 {
		t.Fatalf("no frame-src in the page's CSP: %s", csp)
	}

	// The fake, in process: no network, no key, no spend.
	fake := miosa.NewFake()
	client := fake.Client()
	if !client.Fake() {
		t.Fatal("the dry run must use the fake client")
	}
	ctx := context.Background()
	comp, err := client.CreateComputer(ctx, miosa.CreateComputerInput{WorkspaceID: uuid.New(), Name: "fos-dryrun", Size: "small"}, "w15-00-dry-run")
	if err != nil {
		t.Fatal(err)
	}
	embed, err := client.ComputerEmbed(ctx, comp.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !anyAllows(frames, embed.URL) {
		t.Fatalf("the page's frame-src %v doesn't allow the desktop's embed URL host (%s)", frames, embed.URL)
	}
	// MIOSA's docs show the same host shape for desktop_url.
	if !anyAllows(frames, "https://agent-1.computer.miosa.ai/desktop/index.html") {
		t.Fatalf("frame-src %v doesn't allow the documented desktop_url host", frames)
	}
	// A desktop on a host MIOSA doesn't own is refused.
	fake.SetMode(miosa.ModeEmbedBadHost)
	bad, err := client.ComputerEmbed(ctx, comp.ID)
	if err != nil {
		t.Fatal(err)
	}
	if anyAllows(frames, bad.URL) {
		t.Fatalf("frame-src %v allows a foreign embed host (%s)", frames, bad.URL)
	}
	for _, foreign := range []string{"http://x.computer.miosa.ai/", "https://computer.miosa.ai.evil.example/", "https://evilcomputer.miosa.ai/"} {
		if anyAllows(frames, foreign) {
			t.Errorf("frame-src %v allows %s", frames, foreign)
		}
	}

	// MIOSA's gateway lets the static MIOSA domain embed, not a custom one.
	static := "https://founderos.brody.miosa.app"
	if !anyAllows(miosaEmbedDefaults, static) {
		t.Fatalf("MIOSA's default embed origins don't cover the static domain %s", static)
	}
	if anyAllows(miosaEmbedDefaults, "https://app.example.com") {
		t.Fatal("a custom domain should need MIOSA's tenant config")
	}

	// The recipe's fixed settings pass the production boot checks once the
	// operator fills the URLs (and the box runs on S3).
	filled := map[string]string{}
	for k, v := range env {
		filled[k] = v
	}
	for _, k := range []string{"BASE_URL", "APP_URL", "FOUNDEROS_API_URL", "FOS_WORKER_PUBLIC_URL", "ALLOWED_ORIGINS"} {
		filled[k] = static
	}
	filled["OPTIMAL_ENGINE_URL"] = "http://oe.internal:4200"
	filled["OPTIMAL_BOOTSTRAP_KEY"] = "oe_" + strings.Repeat("a", 24) + "_" + strings.Repeat("b", 48)
	if r := CheckProduction(func(k string) string { return filled[k] }, "/app"); r.Err() != nil || len(r.Warnings) != 0 {
		t.Fatalf("the MIOSA recipe's settings: %v %v", r.Err(), r.Warnings)
	}
}
