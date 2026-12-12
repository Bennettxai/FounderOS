// Package spa serves a single-page app's static build with a fallback to its
// index.html, for the two SPAs W13 serves beside FounderOS's own web build:
// the BusinessOS desktop (desktophost, its own listener) and Canopy (under
// /canopy/ on the API's listener). FounderOS's web build has its own server
// (webserve) because its CSP is computed from its index.html.
//
// Files are read through os.Root, so a symlink that leaves the build, a ".."
// segment or a dotfile is refused, and a missing asset is a 404, never the
// page.
package spa

import (
	"errors"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"syscall"
)

// Server serves one build folder.
type Server struct {
	dir     string
	root    *os.Root
	headers func(h http.Header, file string)
}

// New opens dir, which must hold index.html. headers sets each response's
// own headers (CSP, frame rules); file is "index.html" for the page.
func New(dir string, headers func(h http.Header, file string)) (*Server, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	st, err := os.Stat(filepath.Join(abs, "index.html"))
	if err != nil || !st.Mode().IsRegular() {
		return nil, fmt.Errorf("%s has no index.html", abs)
	}
	root, err := os.OpenRoot(abs)
	if err != nil {
		return nil, err
	}
	if headers == nil {
		headers = func(http.Header, string) {}
	}
	return &Server{dir: abs, root: root, headers: headers}, nil
}

// HasBuild reports whether dir holds a build New would serve.
func HasBuild(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	st, err := os.Stat(filepath.Join(dir, "index.html"))
	return err == nil && st.Mode().IsRegular()
}

// Dir is the build folder.
func (s *Server) Dir() string { return s.dir }

// Index is the build's index.html, read fresh.
func (s *Server) Index() ([]byte, error) { return s.root.ReadFile("index.html") }

// Clean maps a request path (already relative to the app's base) to a file
// name inside the build; ok is false for a refused path.
func Clean(urlPath string) (name string, ok bool) {
	if strings.ContainsAny(urlPath, "\x00\\") {
		return "", false
	}
	for _, seg := range strings.Split(urlPath, "/") {
		if strings.HasPrefix(seg, ".") {
			return "", false // dotfiles, "." and ".." segments
		}
	}
	return strings.TrimPrefix(path.Clean("/"+urlPath), "/"), true
}

var notFound = []byte("404 page not found")

// NotFound writes the plain 404 every refusal gets.
func NotFound(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write(notFound)
}

// Serve answers one GET or HEAD for rel, the path inside the app.
func (s *Server) Serve(w http.ResponseWriter, r *http.Request, rel string) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		NotFound(w)
		return
	}
	name, ok := Clean(rel)
	if !ok {
		NotFound(w)
		return
	}
	if name == "" || name == "index.html" {
		s.serveIndex(w, r)
		return
	}
	f, err := s.root.Open(name)
	if err == nil {
		defer f.Close()
		if st, serr := f.Stat(); serr == nil && st.Mode().IsRegular() {
			s.headers(w.Header(), name)
			if t := mime.TypeByExtension(strings.ToLower(path.Ext(name))); t != "" {
				w.Header().Set("Content-Type", t)
			} else {
				w.Header().Set("Content-Type", "application/octet-stream")
			}
			if strings.HasPrefix(name, "_app/immutable/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			http.ServeContent(w, r, name, st.ModTime(), f)
			return
		}
	} else if !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, syscall.ENOTDIR) {
		NotFound(w) // a symlink out of the build, or unreadable
		return
	}
	if strings.Contains(path.Base(name), ".") {
		NotFound(w) // a missing asset is a 404, never the page
		return
	}
	s.serveIndex(w, r) // an app route: the client router takes it
}

func (s *Server) serveIndex(w http.ResponseWriter, r *http.Request) {
	f, err := s.root.Open("index.html")
	if err != nil {
		NotFound(w)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		NotFound(w)
		return
	}
	s.headers(w.Header(), "index.html")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, "index.html", st.ModTime(), f)
}
