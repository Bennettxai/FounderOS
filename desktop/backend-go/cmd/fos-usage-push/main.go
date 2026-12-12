// Command fos-usage-push sends this machine's Claude Code and Codex token
// burn to a FounderOS server (W04 §3.2, W04-10).
//
// It reads the same folders the server's local reader does, with the same
// parser (internal/founderos/burn/parse), folds them per day in the
// workspace's timezone, and posts the last 35 days to
// POST /api/v1/fos-worker/usage/readings. Only numbers leave the machine:
// plan, day, model, lane and token counts. Never transcript text, never a
// path.
//
//	fos-usage-push init --api https://fos.example.com --machine mac-mini   # asks for the token, echo off
//	fos-usage-push --once                                                   # one push
//	fos-usage-push install                                                  # a LaunchAgent, every 15 minutes
//
// The config lives in ~/.config/founderos/usage-push.json with mode 0600.
// The pusher refuses http:// for anything but a loopback address.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/rhl/businessos-backend/internal/founderos/burn"
)

// Config is usage-push.json.
type Config struct {
	API     string `json:"api"`
	Token   string `json:"token"`
	Machine string `json:"machine"`
	// Sources is FOS_USAGE_SOURCES's format; empty for the default folders.
	Sources string `json:"sources,omitempty"`
}

// LaunchLabel is the LaunchAgent's label.
const LaunchLabel = "com.founderos.usage-push"

func configPath(home string) string {
	return filepath.Join(home, ".config", "founderos", "usage-push.json")
}

// CheckAPI refuses anything but https, except http to a loopback host.
func CheckAPI(raw string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("--api must be a URL like https://fos.example.com")
	}
	switch u.Scheme {
	case "https":
	case "http":
		host := u.Hostname()
		ip := net.ParseIP(host)
		if !(strings.EqualFold(host, "localhost") || (ip != nil && ip.IsLoopback())) {
			return "", fmt.Errorf("refusing http:// to %s: the token would cross the network in the clear. Use https", host)
		}
	default:
		return "", fmt.Errorf("--api must start with https://")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

// LoadConfig reads the config, refusing one that others can read.
func LoadConfig(home string) (Config, error) {
	p := configPath(home)
	st, err := os.Stat(p)
	if err != nil {
		return Config{}, fmt.Errorf("no config at %s: run fos-usage-push init first", p)
	}
	if st.Mode().Perm()&0o077 != 0 {
		return Config{}, fmt.Errorf("%s is readable by others (mode %o); run chmod 600 on it", p, st.Mode().Perm())
	}
	b, err := os.ReadFile(p)
	if err != nil {
		return Config{}, err
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return Config{}, fmt.Errorf("%s isn't valid JSON", p)
	}
	if c.API, err = CheckAPI(c.API); err != nil {
		return Config{}, err
	}
	return c, nil
}

// SaveConfig writes the config with mode 0600 (its folder 0700).
func SaveConfig(home string, c Config) error {
	p := configPath(home)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(c, "", "  ")
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	if err := os.Chmod(tmp, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

// Readings folds this machine's folders into a push body for the last
// keepDays days in loc.
func Readings(c Config, home string, loc *time.Location, keepDays int, now time.Time) burn.PushBody {
	_, srcs, _ := burn.ParseSources(c.Sources, home)
	r := burn.NewReader(srcs)
	r.Now = func() time.Time { return now }
	p := r.Pass(loc)
	from := burn.AddDays(burn.DayIn(now, loc), -(keepDays - 1))
	body := burn.PushBody{Machine: c.Machine, Sources: p.Sources, ReadAt: p.ReadAt, Readings: []burn.PushReading{}}
	for _, row := range p.Rows {
		if row.Day < from {
			continue
		}
		cr := row.CacheRead
		body.Readings = append(body.Readings, burn.PushReading{Plan: row.Plan, Day: row.Day, Model: row.Model, Lane: row.Lane,
			Input: *row.Input, Output: *row.Output, CacheWrite: *row.CacheWrite, CacheRead: cr})
	}
	plans := make([]string, 0, len(p.Windows))
	for plan := range p.Windows {
		plans = append(plans, plan)
	}
	sort.Strings(plans)
	for _, plan := range plans {
		for _, w := range p.Windows[plan] {
			body.Limits = append(body.Limits, burn.PushLimit{Plan: plan, Window: w.Window, UsedPct: w.UsedPct, WindowMinutes: w.WindowMinutes, ResetsAt: w.ResetsAt})
		}
	}
	if len(body.Readings) > burn.MaxPushReadings {
		body.Readings = body.Readings[len(body.Readings)-burn.MaxPushReadings:]
	}
	return body
}

type client struct {
	c    Config
	http *http.Client
}

func (cl client) do(method, path string, body any, out any) error {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, cl.c.API+path, rd)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+cl.c.Token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "fos-usage-push")
	res, err := cl.http.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode >= 300 {
		var e struct {
			Error struct {
				Code    string `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		_ = json.Unmarshal(raw, &e)
		if e.Error.Message != "" {
			return fmt.Errorf("%s %s: %d %s: %s", method, path, res.StatusCode, e.Error.Code, e.Error.Message)
		}
		return fmt.Errorf("%s %s: %d", method, path, res.StatusCode)
	}
	if out != nil {
		return json.Unmarshal(raw, out)
	}
	return nil
}

// PushOnce reads and sends one push.
func PushOnce(c Config, home string, now time.Time, hc *http.Client) (burn.PushResult, error) {
	cl := client{c: c, http: hc}
	var cfg burn.PushConfig
	if err := cl.do(http.MethodGet, "/api/v1/fos-worker/usage/config", nil, &cfg); err != nil {
		return burn.PushResult{}, err
	}
	loc, err := time.LoadLocation(cfg.Timezone)
	if err != nil {
		loc = time.UTC
	}
	keep := cfg.KeepDays
	if keep <= 0 || keep > burn.KeepDays {
		keep = burn.KeepDays
	}
	body := Readings(c, home, loc, keep, now)
	var res burn.PushResult
	err = cl.do(http.MethodPost, "/api/v1/fos-worker/usage/readings", body, &res)
	return res, err
}

// Plist is the LaunchAgent that runs --once every 15 minutes.
func Plist(bin, home string) string {
	logs := filepath.Join(home, "Library", "Logs", "fos-usage-push.log")
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>` + LaunchLabel + `</string>
  <key>ProgramArguments</key><array><string>` + bin + `</string><string>--once</string></array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>` + logs + `</string>
  <key>StandardErrorPath</key><string>` + logs + `</string>
</dict>
</plist>
`
}

// Install writes the LaunchAgent and (unless load is false) loads it.
func Install(home, bin string, load bool) (string, error) {
	if _, err := LoadConfig(home); err != nil {
		return "", err
	}
	dir := filepath.Join(home, "Library", "LaunchAgents")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	p := filepath.Join(dir, LaunchLabel+".plist")
	if err := os.WriteFile(p, []byte(Plist(bin, home)), 0o644); err != nil {
		return "", err
	}
	if load {
		_ = exec.Command("launchctl", "unload", p).Run()
		if out, err := exec.Command("launchctl", "load", "-w", p).CombinedOutput(); err != nil {
			return p, fmt.Errorf("launchctl load: %v: %s", err, strings.TrimSpace(string(out)))
		}
	}
	return p, nil
}

// readToken reads the token from stdin, with echo off on a terminal.
func readToken(in *os.File) (string, error) {
	fi, _ := in.Stat()
	tty := fi != nil && fi.Mode()&os.ModeCharDevice != 0
	if tty {
		fmt.Fprint(os.Stderr, "Reporter token: ")
		off := exec.Command("stty", "-echo")
		off.Stdin = in
		_ = off.Run()
		defer func() {
			on := exec.Command("stty", "echo")
			on.Stdin = in
			_ = on.Run()
			fmt.Fprintln(os.Stderr)
		}()
	}
	line, err := bufio.NewReader(in).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	tok := strings.TrimSpace(line)
	if tok == "" {
		return "", fmt.Errorf("no token given")
	}
	return tok, nil
}

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "fos-usage-push:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	if len(args) > 0 && args[0] == "init" {
		fs := flag.NewFlagSet("init", flag.ContinueOnError)
		api := fs.String("api", "", "the FounderOS server, https://")
		machine := fs.String("machine", "", "this machine's name (default the host name)")
		sources := fs.String("sources", "", "claude=<folder>,codex=<folder> (default the standard folders)")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		a, err := CheckAPI(*api)
		if err != nil {
			return err
		}
		name := strings.TrimSpace(*machine)
		if name == "" {
			name = burn.MachineName(os.Getenv)
		}
		tok, err := readToken(os.Stdin)
		if err != nil {
			return err
		}
		if err := SaveConfig(home, Config{API: a, Token: tok, Machine: name, Sources: *sources}); err != nil {
			return err
		}
		fmt.Println("Saved", configPath(home), "(mode 600).")
		return nil
	}
	if len(args) > 0 && args[0] == "install" {
		bin, err := os.Executable()
		if err != nil {
			return err
		}
		p, err := Install(home, bin, true)
		if err != nil {
			return err
		}
		fmt.Println("Loaded", p, "(every 15 minutes).")
		return nil
	}
	fs := flag.NewFlagSet("fos-usage-push", flag.ContinueOnError)
	once := fs.Bool("once", false, "push once and exit")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if !*once {
		return fmt.Errorf("say --once, init or install")
	}
	c, err := LoadConfig(home)
	if err != nil {
		return err
	}
	res, err := PushOnce(c, home, time.Now(), &http.Client{Timeout: 60 * time.Second})
	if err != nil {
		return err
	}
	fmt.Printf("Sent: %d stored, %d skipped.\n", res.Stored, res.Skipped)
	return nil
}
