package contentlab_test

import (
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/contentlab"
)

func root() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "..", "..")
}

// M03-A01, A02: the committed fragment equals the generated one.
func TestContentLabContractFragment(t *testing.T) {
	fork, err := os.ReadFile(filepath.Join(root(), "services", "content-lab", "openapi.internal.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	got, err := contentlab.ContractFragment(fork)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root(), "docs", "founderos", "openapi", "contentlab.yaml")
	if os.Getenv("FOS_WRITE_CONTRACT") == "1" {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	cur, _ := os.ReadFile(path)
	if string(cur) != string(got) {
		t.Fatal("docs/founderos/openapi/contentlab.yaml is stale: FOS_WRITE_CONTRACT=1 go test ./internal/founderos/contentlab -run TestContentLabContractFragment")
	}
	for _, e := range contentlab.EventTypes {
		if !contains(string(got), "event: "+e) {
			t.Fatalf("event %s missing from the contract", e)
		}
	}
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (len(sub) == 0 || indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
