package platform

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config is every FounderOS setting, read straight from env (SPEC §4.2 item 3:
// no change to upstream's internal/config). Values are never logged.
type Config struct {
	Environment        string // ENVIRONMENT
	SecretKey          string // SECRET_KEY (session cookies; media links only while FOS_MEDIA_KEY is unset)
	TokenEncryptionKey string // TOKEN_ENCRYPTION_KEY (workspace secrets)
	MediaKey           string // FOS_MEDIA_KEY: signs media links (W01-SEC-11b)
	MediaKeyPrevious   string // FOS_MEDIA_KEY_PREVIOUS: still verifies, for one link lifetime after a rotation

	Fakes           map[string]bool // FOS_FAKES=llm,miosa,...
	LiveSpendOK     bool            // FOS_LIVE_SPEND_OK=1
	LiveSpendCapUSD float64         // FOS_LIVE_SPEND_CAP_USD, default 0

	Storage    string // FOS_STORAGE: local (default) or s3
	StorageDir string // FOS_STORAGE_DIR, default <repo>/.fos-data/storage
	S3Endpoint string // FOS_S3_ENDPOINT
	S3Bucket   string // FOS_S3_BUCKET
	S3Key      string // FOS_S3_KEY
	S3Secret   string // FOS_S3_SECRET

	WebPort         int    // FOS_WEB_PORT, default 5300
	WorkerPublicURL string // FOS_WORKER_PUBLIC_URL

	LLM    LLMConfig
	OE     OEConfig
	MIOSA  MIOSAConfig
	CINTEL CINTELConfig

	// Runtime knobs (not env): tests shorten them.
	SSEHeartbeat  time.Duration // default 15 s (§6.5)
	SweepInterval time.Duration // approvals expiry and idempotency sweep, default 1 min
}

// LLMConfig is §6.9 / §11 Models.
type LLMConfig struct {
	Provider     string // LLM_PROVIDER
	AnthropicKey string // ANTHROPIC_API_KEY
	GatewayURL   string // LLM_GATEWAY_URL
	GatewayKey   string // LLM_GATEWAY_KEY
	ModelAgent   string // LLM_MODEL_AGENT, default claude-sonnet-5-5
	ModelRouter  string // LLM_MODEL_ROUTER, default claude-haiku-5-5
	ModelDeep    string // LLM_MODEL_DEEP, default claude-opus-5-5
	ModelCheap   string // LLM_MODEL_CHEAP, default claude-haiku-5-5
}

// OEConfig is §11 OptimalEngine.
type OEConfig struct {
	URL          string // OPTIMAL_ENGINE_URL
	BootstrapKey string // OPTIMAL_BOOTSTRAP_KEY
	AuthRequired bool   // OPTIMAL_AUTH_REQUIRED, default true
	OllamaURL    string // OPTIMAL_OLLAMA_URL
}

// MIOSAConfig is §11 MIOSA. Upstream's MIOSA_API_KEY is never read (R5).
type MIOSAConfig struct {
	APIKey  string // FOS_MIOSA_API_KEY
	BaseURL string // MIOSA_BASE_URL
}

// CINTELConfig is §11 CINTEL.
type CINTELConfig struct {
	URL         string // CINTEL_URL
	InternalKey string // CINTEL_INTERNAL_KEY
}

// LoadConfig reads Config from the process environment.
func LoadConfig() Config { return ConfigFrom(os.Getenv) }

// ConfigFrom reads Config through getenv (tests pass a map lookup).
func ConfigFrom(getenv func(string) string) Config {
	get := func(k string) string { return strings.TrimSpace(getenv(k)) }
	c := Config{
		Environment:        get("ENVIRONMENT"),
		SecretKey:          get("SECRET_KEY"),
		TokenEncryptionKey: get("TOKEN_ENCRYPTION_KEY"),
		MediaKey:           get("FOS_MEDIA_KEY"),
		MediaKeyPrevious:   get("FOS_MEDIA_KEY_PREVIOUS"),
		Fakes:              map[string]bool{},
		LiveSpendOK:        get("FOS_LIVE_SPEND_OK") == "1",
		Storage:            strings.ToLower(get("FOS_STORAGE")),
		StorageDir:         get("FOS_STORAGE_DIR"),
		S3Endpoint:         get("FOS_S3_ENDPOINT"),
		S3Bucket:           get("FOS_S3_BUCKET"),
		S3Key:              get("FOS_S3_KEY"),
		S3Secret:           get("FOS_S3_SECRET"),
		WebPort:            5300,
		WorkerPublicURL:    get("FOS_WORKER_PUBLIC_URL"),
		LLM: LLMConfig{
			Provider:     get("LLM_PROVIDER"),
			AnthropicKey: get("ANTHROPIC_API_KEY"),
			GatewayURL:   get("LLM_GATEWAY_URL"),
			GatewayKey:   get("LLM_GATEWAY_KEY"),
			ModelAgent:   orDefault(get("LLM_MODEL_AGENT"), "claude-sonnet-5-5"),
			ModelRouter:  orDefault(get("LLM_MODEL_ROUTER"), "claude-haiku-5-5"),
			ModelDeep:    orDefault(get("LLM_MODEL_DEEP"), "claude-opus-5-5"),
			ModelCheap:   orDefault(get("LLM_MODEL_CHEAP"), "claude-haiku-5-5"),
		},
		OE: OEConfig{
			URL:          get("OPTIMAL_ENGINE_URL"),
			BootstrapKey: get("OPTIMAL_BOOTSTRAP_KEY"),
			AuthRequired: get("OPTIMAL_AUTH_REQUIRED") != "false",
			OllamaURL:    get("OPTIMAL_OLLAMA_URL"),
		},
		MIOSA:         MIOSAConfig{APIKey: get("FOS_MIOSA_API_KEY"), BaseURL: get("MIOSA_BASE_URL")},
		CINTEL:        CINTELConfig{URL: get("CINTEL_URL"), InternalKey: get("CINTEL_INTERNAL_KEY")},
		SSEHeartbeat:  15 * time.Second,
		SweepInterval: time.Minute,
	}
	for _, f := range strings.Split(get("FOS_FAKES"), ",") {
		if f = strings.ToLower(strings.TrimSpace(f)); f != "" {
			c.Fakes[f] = true
		}
	}
	if v, err := strconv.ParseFloat(get("FOS_LIVE_SPEND_CAP_USD"), 64); err == nil && v > 0 {
		c.LiveSpendCapUSD = v
	}
	if v, err := strconv.Atoi(get("FOS_WEB_PORT")); err == nil && v > 0 {
		c.WebPort = v
	}
	if c.Storage == "" {
		c.Storage = "local"
	}
	if c.StorageDir == "" {
		c.StorageDir = filepath.Join(RepoRoot(), ".fos-data", "storage")
	}
	return c
}

// IsProduction mirrors upstream's ENVIRONMENT check.
func (c Config) IsProduction() bool { return c.Environment == "production" }

func orDefault(v, d string) string {
	if v == "" {
		return d
	}
	return v
}

// RepoRoot finds the repo root by walking up from the working directory to
// the first directory holding .git. Falls back to the working directory.
func RepoRoot() string {
	wd, err := os.Getwd()
	if err != nil {
		return "."
	}
	for dir := wd; ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, ".git")); err == nil {
			return dir
		}
		if parent := filepath.Dir(dir); parent == dir {
			return wd
		}
	}
}
