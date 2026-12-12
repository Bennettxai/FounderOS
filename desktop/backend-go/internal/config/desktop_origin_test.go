package config

import (
	"slices"
	"testing"
)

// X32: the packaged desktop app's renderer is app://localhost and calls the API
// with credentials, so the default allowed origins include it.
func TestDefaultAllowedOriginsIncludeThePackagedApp(t *testing.T) {
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("ALLOWED_ORIGINS", "")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !slices.Contains(cfg.AllowedOrigins, "app://localhost") {
		t.Fatalf("default ALLOWED_ORIGINS %v lack app://localhost", cfg.AllowedOrigins)
	}
}

func TestAllowedOriginsKeepTheAppSchemeFromEnv(t *testing.T) {
	t.Setenv("ENVIRONMENT", "development")
	t.Setenv("ALLOWED_ORIGINS", "http://127.0.0.1:5300, app://localhost, *, ftp://x")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	want := []string{"http://127.0.0.1:5300", "app://localhost"}
	if !slices.Equal(cfg.AllowedOrigins, want) {
		t.Fatalf("ALLOWED_ORIGINS parsed to %v, want %v", cfg.AllowedOrigins, want)
	}
}
