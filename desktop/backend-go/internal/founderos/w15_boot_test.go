package founderos

import (
	"testing"
)

// TestBootRunsProductionChecks (W15-18): Boot's first step is
// hosting.CheckProduction, and a refusal stops the process before anything
// starts. The rules themselves are TestProductionBootChecks.
func TestBootRunsProductionChecks(t *testing.T) {
	code := -1
	exit = func(c int) { code = c; panic("exit") }
	t.Cleanup(func() { exit = osExit })

	t.Setenv("ENVIRONMENT", "production")
	t.Setenv("FOS_FAKES", "llm")
	t.Setenv("BASE_URL", "https://app.example.test")
	t.Setenv("APP_URL", "https://app.example.test")
	t.Setenv("FOS_STORAGE", "s3")
	func() {
		defer func() { _ = recover() }()
		Boot(t.Context(), nil, nil, false)
	}()
	if code != 1 {
		t.Fatalf("Boot in production with FOS_FAKES set: exit code %d, want 1", code)
	}

	code = -1
	t.Setenv("ENVIRONMENT", "development")
	checkProduction()
	if code != -1 {
		t.Fatalf("development: exit %d", code)
	}
}
