package hosting

import (
	"errors"
	"strings"
	"testing"
)

// good is a production env that passes every check: the one-box env's
// shape (deploy/onebox/onebox.env.example) with test values.
func good() map[string]string {
	return map[string]string{
		"ENVIRONMENT":               "production",
		"BASE_URL":                  "https://app.example.test",
		"APP_URL":                   "https://app.example.test",
		"CONTAINER_MANAGER_ENABLED": "false",
		"OPTIMAL_ENGINE_URL":        "http://oe:4200",
		"OPTIMAL_BOOTSTRAP_KEY":     "oe_" + strings.Repeat("a", 24) + "_" + strings.Repeat("b", 48),
		"FOS_STORAGE":               "s3",
		"GIN_MODE":                  "release",
	}
}

func check(env map[string]string) Result {
	return CheckProduction(func(k string) string { return env[k] }, "/app")
}

// TestProductionBootChecks is W15-18: one case per rule.
func TestProductionBootChecks(t *testing.T) {
	if r := check(good()); r.Err() != nil || len(r.Warnings) != 0 {
		t.Fatalf("the good env: %v, warnings %v", r.Err(), r.Warnings)
	}

	cases := []struct {
		name   string
		change map[string]string
		want   string // substring of the refusal; "" means it must pass
	}{
		{"fakes", map[string]string{"FOS_FAKES": "llm,miosa"}, "FOS_FAKES is set (2 fakes)"},
		{"http BASE_URL", map[string]string{"BASE_URL": "http://app.example.test"}, "BASE_URL is http, not https"},
		{"unset BASE_URL (upstream defaults to http)", map[string]string{"BASE_URL": ""}, "BASE_URL is unset"},
		{"http APP_URL", map[string]string{"APP_URL": "http://app.example.test"}, "APP_URL is http, not https"},
		{"unset APP_URL", map[string]string{"APP_URL": ""}, "APP_URL is unset"},
		{"engine URL without its key", map[string]string{"OPTIMAL_BOOTSTRAP_KEY": ""}, "OPTIMAL_ENGINE_URL is set without OPTIMAL_BOOTSTRAP_KEY"},
		{"no engine at all is fine", map[string]string{"OPTIMAL_ENGINE_URL": "", "OPTIMAL_BOOTSTRAP_KEY": ""}, ""},
		{"local storage, default folder", map[string]string{"FOS_STORAGE": ""}, "FOS_STORAGE is local with FOS_STORAGE_DIR unset"},
		{"local storage, explicit local, default folder", map[string]string{"FOS_STORAGE": "local"}, "FOS_STORAGE is local with FOS_STORAGE_DIR unset"},
		{"local storage under the server's folder", map[string]string{"FOS_STORAGE": "local", "FOS_STORAGE_DIR": "/app/.fos-data/storage"}, "FOS_STORAGE_DIR is under /app"},
		{"local storage, relative folder", map[string]string{"FOS_STORAGE": "local", "FOS_STORAGE_DIR": "data/storage"}, "FOS_STORAGE_DIR is under /app"},
		{"local storage on a mounted volume is fine", map[string]string{"FOS_STORAGE": "local", "FOS_STORAGE_DIR": "/data/storage"}, ""},
		{"a sibling folder is not under the root", map[string]string{"FOS_STORAGE": "local", "FOS_STORAGE_DIR": "/application/storage"}, ""},
	}
	if HostedBuild {
		cases = append(cases, struct {
			name   string
			change map[string]string
			want   string
		}{"container manager in the hosted build", map[string]string{"CONTAINER_MANAGER_ENABLED": "true"}, "CONTAINER_MANAGER_ENABLED is true in the hosted build"})
	} else {
		cases = append(cases, struct {
			name   string
			change map[string]string
			want   string
		}{"container manager in the local build is upstream's choice", map[string]string{"CONTAINER_MANAGER_ENABLED": "true"}, ""})
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			env := good()
			for k, v := range c.change {
				env[k] = v
			}
			r := check(env)
			if c.want == "" {
				if r.Err() != nil {
					t.Fatalf("refused: %v", r.Err())
				}
				return
			}
			if !errors.Is(r.Err(), ErrRefused) {
				t.Fatalf("not refused (want %q)", c.want)
			}
			if len(r.Refusals) != 1 || !strings.Contains(r.Refusals[0], c.want) {
				t.Fatalf("refusals %q, want exactly one containing %q", r.Refusals, c.want)
			}
		})
	}

	t.Run("upstream MIOSA_API_KEY warns and starts", func(t *testing.T) {
		env := good()
		env["MIOSA_API_KEY"] = "upstream-key-value"
		r := check(env)
		if r.Err() != nil || len(r.Warnings) != 1 || !strings.Contains(r.Warnings[0], "MIOSA_API_KEY") {
			t.Fatalf("err %v, warnings %q", r.Err(), r.Warnings)
		}
		if strings.Contains(r.Warnings[0], "upstream-key-value") {
			t.Fatal("the warning echoes the key")
		}
	})

	t.Run("gin outside release mode warns and starts", func(t *testing.T) {
		env := good()
		env["GIN_MODE"] = "debug"
		r := check(env)
		if r.Err() != nil || len(r.Warnings) != 1 || !strings.Contains(r.Warnings[0], "GIN_MODE") {
			t.Fatalf("err %v, warnings %q", r.Err(), r.Warnings)
		}
	})

	t.Run("outside production nothing is checked", func(t *testing.T) {
		env := map[string]string{"ENVIRONMENT": "development", "FOS_FAKES": "llm", "BASE_URL": "http://127.0.0.1:8801"}
		if r := check(env); r.Err() != nil || len(r.Warnings) != 0 {
			t.Fatalf("development: %v %v", r.Err(), r.Warnings)
		}
	})

	t.Run("several refusals are all named", func(t *testing.T) {
		env := good()
		env["FOS_FAKES"] = "llm"
		env["BASE_URL"] = "http://x"
		if r := check(env); len(r.Refusals) != 2 {
			t.Fatalf("refusals %q, want 2", r.Refusals)
		}
	})

	t.Run("a URL with credentials is never echoed", func(t *testing.T) {
		env := good()
		env["APP_URL"] = "http://user:hunter2@app.example.test"
		if r := check(env); strings.Contains(r.Err().Error(), "hunter2") {
			t.Fatalf("echoed: %v", r.Err())
		}
	})
}
