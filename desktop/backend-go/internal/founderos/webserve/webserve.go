// Package webserve serves the FounderOS web build (web/dist) from the Go
// server (W15-04), so the packaged app, a browser and a hosted install load
// the page from the server they talk to (D9): one origin for the page, the
// API, its cookies, SSE and WebSockets, with upstream's cookie code
// unchanged.
//
// It is wired in cmd/server/routes.go as gin's NoRoute handler when
// FOS_WEB_DIR is set, so it only ever sees a path no API route matched, and
// the route firewall's allow-list (which keys on matched routes) is
// unchanged. Rules:
//   - GET and HEAD only; anything under /api is never answered here.
//   - A file in the build is served as itself; a path whose last segment has
//     no extension is an app route and gets index.html; anything else is 404.
//   - Dotfiles, traversal and anything outside the build directory are 404
//     (os.Root also refuses symlinks that leave it).
//   - index.html carries W01-SEC-05c's policy, with the inline script's hash
//     computed from the file at startup, and Cache-Control: no-cache. Hashed
//     files under /assets/ are public, max-age=31536000, immutable.
//   - Every response here drops the API middleware's
//     Cross-Origin-Embedder-Policy: require-corp (it would block the MIOSA
//     viewer iframe, compute/detail.tsx) and its no-store Cache-Control and
//     Pragma (they would disable asset caching), CR2. API responses keep
//     them.
//   - index.html gains <meta name="fos-api" content="same-origin">, which
//     tells web/src/api/config.ts that the API is the page's own origin.
package webserve

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gin-gonic/gin"
)

// EnvDir is the build directory's variable (master §8).
const EnvDir = "FOS_WEB_DIR"

// SameOriginMeta is added to index.html's <head>.
const SameOriginMeta = `<meta name="fos-api" content="same-origin" />`

const (
	CacheIndex  = "no-cache"
	CacheAssets = "public, max-age=31536000, immutable"
	CacheOther  = "no-cache"
)

// Types Go's built-in table may lack on a bare container (no mime.types).
var extraTypes = map[string]string{
	".ico":         "image/x-icon",
	".woff2":       "font/woff2",
	".woff":        "font/woff",
	".map":         "application/json",
	".webmanifest": "application/manifest+json",
	".txt":         "text/plain; charset=utf-8",
}

// notFound is gin's own 404 body, as the route firewall sends it, so a
// refused path looks like any unknown one.
var notFound = []byte("404 page not found")

// Server serves one build directory.
type Server struct {
	dir      string
	root     *os.Root
	frameSrc []string

	mu      sync.RWMutex
	index   []byte
	etag    string
	modTime time.Time
	size    int64
	csp     string
}

// Options for New.
type Options struct {
	// FrameSrc is FOS_CSP_FRAME_SRC, parsed (ParseFrameSrc).
	FrameSrc []string
}

// FromEnv builds the server from FOS_WEB_DIR. It returns nil, nil when the
// variable is unset (no web serving: make fos-dev keeps Vite).
func FromEnv(getenv func(string) string) (*Server, error) {
	dir := strings.TrimSpace(getenv(EnvDir))
	if dir == "" {
		return nil, nil
	}
	return New(dir, Options{FrameSrc: ParseFrameSrc(getenv("FOS_CSP_FRAME_SRC"))})
}

// New opens dir, which must hold index.html, and computes the page's policy
// from it.
func New(dir string, opts Options) (*Server, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil, fmt.Errorf("%s=%s: %w", EnvDir, dir, err)
	}
	s := &Server{dir: dir, root: root, frameSrc: opts.FrameSrc}
	if err := s.load(); err != nil {
		root.Close()
		return nil, fmt.Errorf("%s=%s has no index.html (build web/ with npm run build): %w", EnvDir, dir, err)
	}
	return s, nil
}

// load reads index.html and computes what is served with it. Called at
// start-up, and again when the file changes (a rebuild under a running
// server: make fos-app rebuilds web/dist when a source is newer), so the
// page, its policy hash and its asset names never go stale.
func (s *Server) load() error {
	st, err := s.root.Stat("index.html")
	if err != nil {
		return err
	}
	raw, err := s.root.ReadFile("index.html")
	if err != nil {
		return err
	}
	html := string(raw)
	index := injectMeta(html)
	sum := sha256.Sum256(index)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.index = index
	s.etag = `"` + hex.EncodeToString(sum[:8]) + `"`
	s.modTime = st.ModTime()
	s.size = st.Size()
	s.csp = ContentSecurityPolicy(CSPInput{ScriptHashes: InlineScriptHashes(html), FrameSrc: s.frameSrc})
	return nil
}

// refresh reloads index.html when its size or time changed.
func (s *Server) refresh() {
	st, err := s.root.Stat("index.html")
	if err != nil {
		return // mid-rebuild: keep serving the last good page
	}
	s.mu.RLock()
	same := st.ModTime().Equal(s.modTime) && st.Size() == s.size
	s.mu.RUnlock()
	if !same {
		_ = s.load()
	}
}

// Dir is the build directory being served.
func (s *Server) Dir() string { return s.dir }

// CSP is the page's policy.
func (s *Server) CSP() string {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.csp
}

// Index is index.html as served.
func (s *Server) Index() []byte {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.index
}

func injectMeta(html string) []byte {
	i := strings.Index(strings.ToLower(html), "</head>")
	if i < 0 {
		return []byte(SameOriginMeta + html)
	}
	return []byte(html[:i] + "    " + SameOriginMeta + "\n  " + html[i:])
}

// isAPI reports a path the web build must never answer.
func isAPI(p string) bool {
	return p == "/api" || strings.HasPrefix(p, "/api/")
}

// clean returns the file name inside the build for a request path, or ok
// false when the path is refused (dotfile, traversal, NUL, backslash).
func clean(urlPath string) (name string, ok bool) {
	if strings.ContainsAny(urlPath, "\x00\\") {
		return "", false
	}
	for _, seg := range strings.Split(urlPath, "/") {
		if strings.HasPrefix(seg, ".") {
			return "", false // dotfiles, "." and ".." segments
		}
	}
	p := path.Clean("/" + urlPath)
	return strings.TrimPrefix(p, "/"), true
}

func hasExtension(name string) bool {
	return strings.Contains(path.Base(name), ".")
}

// headers sets the overrides every web response carries.
func (s *Server) headers(h http.Header, cache string) {
	h.Del("Cross-Origin-Embedder-Policy")
	h.Del("Pragma")
	h.Set("Cache-Control", cache)
	h.Set("Content-Security-Policy", s.CSP())
}

func refuse(c *gin.Context) {
	c.Header("Content-Type", "text/plain")
	c.Status(http.StatusNotFound)
	_, _ = c.Writer.Write(notFound)
}

// Handle serves one request (gin's NoRoute when FOS_WEB_DIR is set).
func (s *Server) Handle(c *gin.Context) {
	r := c.Request
	if (r.Method != http.MethodGet && r.Method != http.MethodHead) || isAPI(r.URL.Path) {
		refuse(c)
		return
	}
	name, ok := clean(r.URL.Path)
	if !ok {
		refuse(c)
		return
	}
	if name == "" || name == "index.html" {
		s.serveIndex(c)
		return
	}
	f, err := s.root.Open(name)
	if err == nil {
		defer f.Close()
		if st, serr := f.Stat(); serr == nil && st.Mode().IsRegular() {
			s.serveFile(c, name, f, st)
			return
		}
	} else if !errors.Is(err, fs.ErrNotExist) && !isNotDir(err) {
		// Outside the root (a symlink that leaves it) or unreadable.
		refuse(c)
		return
	}
	if hasExtension(name) {
		refuse(c) // a missing asset is a 404, never the page
		return
	}
	s.serveIndex(c) // an app route: the client router takes it
}

func isNotDir(err error) bool { return errors.Is(err, syscall.ENOTDIR) }

func (s *Server) serveIndex(c *gin.Context) {
	s.refresh()
	s.mu.RLock()
	index, etag, modTime := s.index, s.etag, s.modTime
	s.mu.RUnlock()
	h := c.Writer.Header()
	s.headers(h, CacheIndex)
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("ETag", etag)
	http.ServeContent(c.Writer, c.Request, "index.html", modTime, bytes.NewReader(index))
}

func (s *Server) serveFile(c *gin.Context, name string, f *os.File, st fs.FileInfo) {
	h := c.Writer.Header()
	cache := CacheOther
	if strings.HasPrefix(name, "assets/") {
		cache = CacheAssets
	}
	s.headers(h, cache)
	ext := strings.ToLower(path.Ext(name))
	if t, ok := extraTypes[ext]; ok {
		h.Set("Content-Type", t)
	} else if t := mime.TypeByExtension(ext); t != "" {
		h.Set("Content-Type", t)
	} else {
		h.Set("Content-Type", "application/octet-stream")
	}
	var rs io.ReadSeeker = f
	http.ServeContent(c.Writer, c.Request, name, st.ModTime(), rs)
}

// Mount wires the server into a gin engine: every path no route matched
// comes here (routes.go registers no JSON root while the web build is
// served, so "/" comes here too).
func (s *Server) Mount(router *gin.Engine) {
	router.NoRoute(s.Handle)
}
