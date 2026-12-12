package studio_test

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
)

func fragmentPath() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..", "docs", "founderos", "openapi", "studio.yaml")
}

// TestStudioContractFragment (M02-A01, A02, A03): the committed fragment is
// exactly what the route table and the Go shapes render, so every Studio
// route, its gate, its body and response schemas and its SSE events are in
// the contract. FOS_WRITE_CONTRACT=1 rewrites it.
func TestStudioContractFragment(t *testing.T) {
	cfg := platform.ConfigFrom(func(string) string { return "" })
	cfg.StorageDir = t.TempDir()
	d := founderos.Build(cfg, nil, nil)
	got, err := studio.From(d).ContractFragment()
	if err != nil {
		t.Fatal(err)
	}
	if os.Getenv("FOS_WRITE_CONTRACT") == "1" {
		if err := os.WriteFile(fragmentPath(), got, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(fragmentPath())
	if err != nil {
		t.Fatalf("read the fragment: %v (generate it with FOS_WRITE_CONTRACT=1)", err)
	}
	if string(want) != string(got) {
		t.Fatal("docs/founderos/openapi/studio.yaml is out of date: run FOS_WRITE_CONTRACT=1 go test ./internal/founderos/studio -run TestStudioContractFragment, then node scripts/fos/api-bundle.mjs")
	}
}
