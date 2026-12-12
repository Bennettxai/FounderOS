// Package modules is P's module registry (spec/v3/workstreams/P-apps.md §4):
// one checked-in K8 manifest per 2.1 module, embedded in the binary, served
// at GET /api/v1/fos/modules, plus the hooks M's op validator calls for
// module windows (ValidateWindow) and reserved kinds (Reserved), the Apps
// drawer's pins and the landing (FOS_LANDING).
package modules

import (
	"encoding/json"
	"fmt"
	"math"
	"regexp"
	"strings"
)

// Size is a K1 extent pair (common.json $defs/wh).
type Size struct {
	W float64 `json:"w"`
	H float64 `json:"h"`
}

// Route is one page a module serves.
type Route struct {
	Path  string `json:"path"`
	Title string `json:"title"`
}

// Window is one page a module offers as a canvas window. Kind is "module"
// (P mounts the page) or a native K2 kind another workstream renders.
type Window struct {
	Kind      string   `json:"kind"`
	Page      string   `json:"page"`
	Title     string   `json:"title"`
	Default   Size     `json:"default"`
	Min       *Size    `json:"min,omitempty"`
	LiveCost  string   `json:"live_cost,omitempty"`
	Shareable bool     `json:"shareable"`
	GuestEdit []string `json:"guest_edit"`
}

// Widget is a canvas widget a module contributes (CP-P1). The section a Home
// widget reads is its id's suffix.
type Widget struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Default Size   `json:"default"`
}

// XFOS is the FounderOS-only block the registry strips before serving (§4.1).
type XFOS struct {
	FosModule    string   `json:"fos_module"`
	Setup        []string `json:"setup"`
	Private      bool     `json:"private"`
	PrivatePaths []string `json:"private_paths,omitempty"`
}

// Manifest is one K8 v1.1 module manifest.
type Manifest struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Version     string   `json:"version"`
	Publisher   string   `json:"publisher"`
	Icon        string   `json:"icon"`
	Group       string   `json:"group,omitempty"`
	Order       *int     `json:"order,omitempty"`
	Launch      string   `json:"launch,omitempty"`
	Routes      []Route  `json:"routes"`
	Windows     []Window `json:"windows"`
	Widgets     []Widget `json:"widgets,omitempty"`
	Permissions []string `json:"permissions"`
	Data        []string `json:"data"`
	Available   string   `json:"available"`
	XFOS        *XFOS    `json:"x_fos,omitempty"`
}

// Served is the manifest as GET /modules shows it: x_fos stripped and
// available computed for the caller.
func (m Manifest) Served(available string) Manifest {
	m.XFOS = nil
	m.Available = available
	if m.Routes == nil {
		m.Routes = []Route{}
	}
	if m.Windows == nil {
		m.Windows = []Window{}
	}
	if m.Permissions == nil {
		m.Permissions = []string{}
	}
	if m.Data == nil {
		m.Data = []string{}
	}
	for i := range m.Windows {
		if m.Windows[i].GuestEdit == nil {
			m.Windows[i].GuestEdit = []string{}
		}
	}
	return m
}

// WindowPage finds a window page by id.
func (m Manifest) WindowPage(page string) (Window, bool) {
	for _, w := range m.Windows {
		if w.Page == page {
			return w, true
		}
	}
	return Window{}, false
}

// ---- validation against contracts/modules/manifest.json ----
//
// Go has no JSON Schema validator in this module, and Go can't embed the
// schema from outside its module, so validate implements every rule of
// contracts/modules/manifest.json (and the common.json $defs it uses) by
// hand. manifests_test.go keeps the two honest: it runs validate over the
// contract's own fixtures (valid ones pass, invalid ones fail at the path
// _expect.json names) and pins the schema's hash, so a schema change fails
// until this file is reviewed. The web test validates every manifest with
// ajv against the schema itself.

var (
	reID        = regexp.MustCompile(`^[a-z][a-z0-9_]*$`)
	rePublisher = regexp.MustCompile(`^[a-z][a-z0-9_.-]*$`)
	reIcon      = regexp.MustCompile(`^[a-z][a-z0-9_-]*$`)
	rePage      = regexp.MustCompile(`^[a-z][a-z0-9_-]*$`)
	reWidgetID  = regexp.MustCompile(`^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$`)
	rePerm      = regexp.MustCompile(`^((read|write):[a-z][a-z0-9_]*|net:https://[A-Za-z0-9.-]+(:[0-9]{1,5})?)$`)
)

// WindowKinds are K2's 18 kinds (common.json $defs/window_kind).
var WindowKinds = []string{
	"agent_chat", "conductor", "terminal_local", "terminal_cloud", "browser_embed", "browser_local",
	"browser_cloud", "computer", "canvas_board", "video", "notes", "table", "module", "widget",
	"brain", "agents", "whatsapp", "user_module",
}

var liveCosts = []string{"none", "iframe", "webgl", "video", "stream", "native"}
var guestEdits = []string{"send", "navigate", "edit_block", "edit_cell", "draw", "play", "comment"}
var availables = []string{"yes", "needs_setup", "reserved"}

// SchemaError is one rule a manifest breaks, at a JSON pointer.
type SchemaError struct {
	Path string
	Msg  string
}

func (e *SchemaError) Error() string {
	p := e.Path
	if p == "" {
		p = "/"
	}
	return p + ": " + e.Msg
}

type checker struct{ errs []*SchemaError }

func (c *checker) fail(path, format string, args ...any) {
	c.errs = append(c.errs, &SchemaError{Path: path, Msg: fmt.Sprintf(format, args...)})
}

func (c *checker) err() error {
	if len(c.errs) == 0 {
		return nil
	}
	msgs := make([]string, 0, len(c.errs))
	for _, e := range c.errs {
		msgs = append(msgs, e.Error())
	}
	return &ValidationError{Errs: c.errs, msg: strings.Join(msgs, "; ")}
}

// ValidationError lists every rule a document breaks.
type ValidationError struct {
	Errs []*SchemaError
	msg  string
}

func (e *ValidationError) Error() string { return e.msg }

func in(v string, set []string) bool {
	for _, s := range set {
		if s == v {
			return true
		}
	}
	return false
}

func (c *checker) str(path string, v any, minLen, maxLen int, re *regexp.Regexp) (string, bool) {
	s, ok := v.(string)
	if !ok {
		c.fail(path, "must be a string")
		return "", false
	}
	n := len([]rune(s))
	if n < minLen {
		c.fail(path, "must have at least %d characters", minLen)
	}
	if maxLen > 0 && n > maxLen {
		c.fail(path, "must have at most %d characters", maxLen)
	}
	if re != nil && !re.MatchString(s) {
		c.fail(path, "must match %s", re.String())
	}
	return s, true
}

func (c *checker) required(path string, obj map[string]any, keys ...string) {
	for _, k := range keys {
		if _, ok := obj[k]; !ok {
			c.fail(path, "missing required property %q", k)
		}
	}
}

func (c *checker) array(path string, v any, maxItems int) ([]any, bool) {
	a, ok := v.([]any)
	if !ok {
		c.fail(path, "must be an array")
		return nil, false
	}
	if len(a) > maxItems {
		c.fail(path, "must have at most %d items", maxItems)
	}
	return a, true
}

func (c *checker) object(path string, v any) (map[string]any, bool) {
	o, ok := v.(map[string]any)
	if !ok {
		c.fail(path, "must be an object")
	}
	return o, ok
}

// wh is common.json $defs/wh: {w, h} each a number in (0, 1e6].
func (c *checker) wh(path string, v any) {
	o, ok := c.object(path, v)
	if !ok {
		return
	}
	c.required(path, o, "w", "h")
	for _, k := range []string{"w", "h"} {
		x, has := o[k]
		if !has {
			continue
		}
		n, ok := x.(float64)
		if !ok || math.IsNaN(n) || math.IsInf(n, 0) {
			c.fail(path+"/"+k, "must be a number")
			continue
		}
		if n <= 0 || n > 1e6 {
			c.fail(path+"/"+k, "must be > 0 and <= 1000000")
		}
	}
}

func (c *checker) unique(path string, a []any) {
	seen := map[string]bool{}
	for _, x := range a {
		raw, _ := json.Marshal(x)
		if seen[string(raw)] {
			c.fail(path, "must not have duplicate items")
			return
		}
		seen[string(raw)] = true
	}
}

// ValidateDoc checks one decoded manifest against the K8 schema's rules.
func ValidateDoc(doc any) error {
	c := &checker{}
	c.manifest("", doc)
	return c.err()
}

func (c *checker) manifest(base string, doc any) {
	m, ok := c.object(base, doc)
	if !ok {
		return
	}
	c.required(base, m, "id", "name", "version", "publisher", "icon", "routes", "windows", "permissions", "data", "available")
	if v, ok := m["id"]; ok {
		c.str(base+"/id", v, 0, 40, reID)
	}
	if v, ok := m["name"]; ok {
		c.str(base+"/name", v, 1, 60, nil)
	}
	if v, ok := m["version"]; ok {
		c.str(base+"/version", v, 1, 32, nil)
	}
	publisher := ""
	if v, ok := m["publisher"]; ok {
		publisher, _ = c.str(base+"/publisher", v, 0, 64, rePublisher)
	}
	if v, ok := m["icon"]; ok {
		c.str(base+"/icon", v, 0, 64, reIcon)
	}
	if v, ok := m["group"]; ok {
		c.str(base+"/group", v, 1, 40, nil)
	}
	if v, ok := m["order"]; ok {
		n, isNum := v.(float64)
		if !isNum || n != math.Trunc(n) {
			c.fail(base+"/order", "must be an integer")
		} else if n < 0 || n > 10000 {
			c.fail(base+"/order", "must be between 0 and 10000")
		}
	}
	if v, ok := m["launch"]; ok {
		c.str(base+"/launch", v, 0, 64, reIcon)
	}
	if v, ok := m["routes"]; ok {
		if a, ok := c.array(base+"/routes", v, 64); ok {
			for i, r := range a {
				p := fmt.Sprintf("%s/routes/%d", base, i)
				o, ok := c.object(p, r)
				if !ok {
					continue
				}
				c.required(p, o, "path", "title")
				if x, ok := o["path"]; ok {
					if s, ok := c.str(p+"/path", x, 0, 512, nil); ok && !strings.HasPrefix(s, "/") {
						c.fail(p+"/path", "must match ^/")
					}
				}
				if x, ok := o["title"]; ok {
					c.str(p+"/title", x, 1, 80, nil)
				}
			}
		}
	}
	if v, ok := m["windows"]; ok {
		if a, ok := c.array(base+"/windows", v, 32); ok {
			for i, w := range a {
				c.window(fmt.Sprintf("%s/windows/%d", base, i), w)
			}
		}
	}
	if v, ok := m["widgets"]; ok {
		if a, ok := c.array(base+"/widgets", v, 32); ok {
			for i, w := range a {
				p := fmt.Sprintf("%s/widgets/%d", base, i)
				o, ok := c.object(p, w)
				if !ok {
					continue
				}
				c.required(p, o, "id", "title", "default")
				if x, ok := o["id"]; ok {
					c.str(p+"/id", x, 0, 80, reWidgetID)
				}
				if x, ok := o["title"]; ok {
					c.str(p+"/title", x, 1, 80, nil)
				}
				if x, ok := o["default"]; ok {
					c.wh(p+"/default", x)
				}
			}
		}
	}
	if v, ok := m["permissions"]; ok {
		if a, ok := c.array(base+"/permissions", v, 64); ok {
			c.unique(base+"/permissions", a)
			for i, x := range a {
				c.str(fmt.Sprintf("%s/permissions/%d", base, i), x, 0, 0, rePerm)
			}
		}
	}
	if v, ok := m["data"]; ok {
		if a, ok := c.array(base+"/data", v, 64); ok {
			c.unique(base+"/data", a)
			for i, x := range a {
				c.str(fmt.Sprintf("%s/data/%d", base, i), x, 1, 128, nil)
			}
		}
	}
	available := ""
	if v, ok := m["available"]; ok {
		s, isStr := v.(string)
		if !isStr || !in(s, availables) {
			c.fail(base+"/available", "must be one of %s", strings.Join(availables, ", "))
		}
		available = s
	}
	// D52: a user module (any publisher but founderos) is reserved in 2.2.
	if _, has := m["publisher"]; has && publisher != "founderos" {
		if _, has := m["available"]; has && available != "reserved" {
			c.fail(base+"/available", "must be reserved for a publisher other than founderos (D52)")
		}
	}
}

func (c *checker) window(p string, w any) {
	o, ok := c.object(p, w)
	if !ok {
		return
	}
	c.required(p, o, "kind", "page", "title", "default", "shareable", "guest_edit")
	if x, ok := o["kind"]; ok {
		s, isStr := x.(string)
		if !isStr || !in(s, WindowKinds) {
			c.fail(p+"/kind", "must be module or a K2 window kind")
		}
	}
	if x, ok := o["page"]; ok {
		c.str(p+"/page", x, 0, 64, rePage)
	}
	if x, ok := o["title"]; ok {
		c.str(p+"/title", x, 1, 80, nil)
	}
	if x, ok := o["default"]; ok {
		c.wh(p+"/default", x)
	}
	if x, ok := o["min"]; ok {
		c.wh(p+"/min", x)
	}
	if x, ok := o["live_cost"]; ok {
		s, isStr := x.(string)
		if !isStr || !in(s, liveCosts) {
			c.fail(p+"/live_cost", "must be one of %s", strings.Join(liveCosts, ", "))
		}
	}
	shareable, hasShare := o["shareable"]
	if hasShare {
		if _, isBool := shareable.(bool); !isBool {
			c.fail(p+"/shareable", "must be a boolean")
		}
	}
	if x, ok := o["guest_edit"]; ok {
		a, isArr := x.([]any)
		if !isArr {
			c.fail(p+"/guest_edit", "must be an array")
			return
		}
		c.unique(p+"/guest_edit", a)
		for i, g := range a {
			s, isStr := g.(string)
			if !isStr || !in(s, guestEdits) {
				c.fail(fmt.Sprintf("%s/guest_edit/%d", p, i), "must be one of %s", strings.Join(guestEdits, ", "))
			}
		}
		// A page that isn't shareable grants a guest nothing.
		if shareable == false && len(a) > 0 {
			c.fail(p+"/guest_edit", "must be empty when shareable is false")
		}
	}
}

// ValidateList checks a {v, modules} document ($defs/list).
func ValidateList(doc any) error {
	c := &checker{}
	o, ok := c.object("", doc)
	if ok {
		c.required("", o, "v", "modules")
		if v, has := o["v"]; has {
			n, isNum := v.(float64)
			if !isNum || n < 1.1 || n >= 2 {
				c.fail("/v", "must be >= 1.1 and < 2")
			}
		}
		if v, has := o["modules"]; has {
			if a, ok := c.array("/modules", v, 200); ok {
				for i, m := range a {
					c.manifest(fmt.Sprintf("/modules/%d", i), m)
				}
			}
		}
	}
	return c.err()
}
