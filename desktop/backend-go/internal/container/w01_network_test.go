package container

// FounderOS 2.1 W01-SEC-07g (research 04 §2.2): a workspace container has no
// network by default and never a route to the host. Docker isn't installed
// on the build Mac, so the test runs the real ContainerManager against a fake
// Docker API and checks the create request the client actually sends.

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/docker/docker/api/types/container"
	"github.com/docker/docker/api/types/network"
	"github.com/docker/docker/client"
)

type createCall struct {
	Name             string
	HostConfig       *container.HostConfig
	NetworkingConfig *network.NetworkingConfig
}

// fakeDocker answers the calls CreateContainer and
// GetOrCreateFilesystemContainer make, and records every create.
func fakeDocker(t *testing.T) (*client.Client, func() []createCall) {
	t.Helper()
	var mu sync.Mutex
	var creates []createCall
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if i := strings.Index(p[1:], "/"); strings.HasPrefix(p, "/v1.") && i > 0 {
			p = p[i+1:] // drop the API version
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/volumes/"):
			_, _ = io.WriteString(w, `{"Name":"`+strings.TrimPrefix(p, "/volumes/")+`","Driver":"local"}`)
		case r.Method == http.MethodGet && p == "/containers/json":
			_, _ = io.WriteString(w, `[]`)
		case r.Method == http.MethodPost && p == "/containers/create":
			var body struct {
				HostConfig       *container.HostConfig
				NetworkingConfig *network.NetworkingConfig
			}
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("create body: %v", err)
			}
			mu.Lock()
			creates = append(creates, createCall{Name: r.URL.Query().Get("name"), HostConfig: body.HostConfig, NetworkingConfig: body.NetworkingConfig})
			mu.Unlock()
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"Id":"0123456789abcdef0123456789abcdef","Warnings":[]}`)
		case r.Method == http.MethodPost && strings.HasSuffix(p, "/start"):
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected Docker call %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	cli, err := client.NewClientWithOpts(client.WithHost("tcp://"+strings.TrimPrefix(srv.URL, "http://")), client.WithVersion("1.45"), client.WithHTTPClient(srv.Client()))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = cli.Close() })
	return cli, func() []createCall {
		mu.Lock()
		defer mu.Unlock()
		return append([]createCall(nil), creates...)
	}
}

func checkNoHostRoute(t *testing.T, what string, c createCall, wantMode string) {
	t.Helper()
	hc := c.HostConfig
	if hc == nil {
		t.Fatalf("%s: no HostConfig sent", what)
	}
	if string(hc.NetworkMode) != wantMode {
		t.Errorf("%s: NetworkMode %q, want %q", what, hc.NetworkMode, wantMode)
	}
	if hc.NetworkMode.IsHost() || hc.NetworkMode.IsContainer() {
		t.Errorf("%s: NetworkMode %q shares a namespace", what, hc.NetworkMode)
	}
	for _, h := range hc.ExtraHosts {
		if strings.Contains(h, "host-gateway") || strings.Contains(h, "host.docker.internal") {
			t.Errorf("%s: ExtraHosts %q routes to the host", what, h)
		}
	}
	if len(hc.ExtraHosts) != 0 {
		t.Errorf("%s: ExtraHosts %v, want none", what, hc.ExtraHosts)
	}
	if c.NetworkingConfig != nil && len(c.NetworkingConfig.EndpointsConfig) > 0 {
		t.Errorf("%s: attached to networks %v", what, c.NetworkingConfig.EndpointsConfig)
	}
	if wantMode == NetworkNone && len(hc.DNS) > 0 {
		t.Errorf("%s: DNS servers %v on a container with no network", what, hc.DNS)
	}
	if hc.Privileged || !hc.ReadonlyRootfs {
		t.Errorf("%s: privileged %v, read-only root %v", what, hc.Privileged, hc.ReadonlyRootfs)
	}
}

func TestWorkspaceContainerHasNoHostGateway(t *testing.T) {
	for _, mode := range []string{"", NetworkNone, NetworkBridge} {
		cli, creates := fakeDocker(t)
		m := &ContainerManager{cli: cli, ctx: context.Background(), defaultImage: "ubuntu:22.04", containers: map[string]*ContainerInfo{}, network: mode}
		if _, err := m.CreateContainer("user-a", "session-0001", ""); err != nil {
			t.Fatalf("mode %q: create terminal container: %v", mode, err)
		}
		if _, err := m.GetOrCreateFilesystemContainer("user-a"); err != nil {
			t.Fatalf("mode %q: create files container: %v", mode, err)
		}
		got := creates()
		if len(got) != 2 {
			t.Fatalf("mode %q: %d creates, want 2", mode, len(got))
		}
		want := NetworkNone
		if mode == NetworkBridge {
			want = NetworkBridge // the operator's opt-in, still with no host route
		}
		checkNoHostRoute(t, "terminal container (mode "+mode+")", got[0], want)
		checkNoHostRoute(t, "files container (mode "+mode+")", got[1], NetworkNone)
	}

	// The opt-in is the only other mode; the host's network, another
	// container's and any named network are refused at start-up.
	for v, want := range map[string]string{"": NetworkNone, "none": NetworkNone, " NONE ": NetworkNone, "bridge": NetworkBridge} {
		got, err := NetworkFromEnv(func(string) string { return v })
		if err != nil || got != want {
			t.Errorf("FOS_CONTAINER_NETWORK=%q: %q %v, want %q", v, got, err, want)
		}
	}
	for _, v := range []string{"host", "HOST", "container:abc123", "my-net", "default", "host-gateway"} {
		if got, err := NetworkFromEnv(func(string) string { return v }); err == nil {
			t.Errorf("FOS_CONTAINER_NETWORK=%q accepted as %q", v, got)
		}
	}

	// No Go file outside tests, anywhere in the server, asks Docker for the
	// host gateway again.
	root, _ := filepath.Abs("../..")
	for _, dir := range []string{"internal", "cmd"} {
		_ = filepath.WalkDir(filepath.Join(root, dir), func(p string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(p, ".go") || strings.HasSuffix(p, "_test.go") {
				return nil
			}
			b, _ := os.ReadFile(p)
			if strings.Contains(string(b), ":host-gateway") {
				t.Errorf("%s asks for the host gateway", p)
			}
			return nil
		})
	}
}
