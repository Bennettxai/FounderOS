package importglados

import (
	"context"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// DriveIDAttr is the extended attribute Drive for desktop puts on each file:
// its Drive file id (research 02 §0.7).
const DriveIDAttr = "com.google.drivefs.item-id#S"

var driveIDRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`)

// finalsPrefix is the Finals folder (80.5 GB): never copied, always linked.
const finalsPrefix = "04 Finals/"

// library is the Content Library, read only: the importer stats, reads
// xattrs and reads bytes there, and never writes under it (W09-41).
type library struct {
	root string
}

// rel cleans a GladOS path to a Library-relative one, or "" when it would
// leave the Library.
func (l library) rel(p string) string {
	p = strings.TrimSpace(strings.ReplaceAll(p, "\\", "/"))
	if p == "" {
		return ""
	}
	if l.root != "" && strings.HasPrefix(p, l.root+"/") {
		p = strings.TrimPrefix(p, l.root+"/")
	}
	if path.IsAbs(p) {
		return ""
	}
	c := path.Clean(p)
	if c == "." || c == ".." || strings.HasPrefix(c, "../") {
		return ""
	}
	return c
}

func (l library) abs(rel string) string { return filepath.Join(l.root, filepath.FromSlash(rel)) }

// found is a resolved file.
type found struct {
	Rel  string
	Abs  string
	Size int64
	Code string // "", remapped, found_by_convention
}

// resolve finds a row's file: its own path, then 07 Assets → 08 Assets, then
// the Styles/<slug>/v<N>/ convention. tried lists every path looked at.
func (l library) resolve(p string, convention ...string) (found, []string) {
	var tried []string
	try := func(rel, code string) (found, bool) {
		if rel == "" || has(tried, rel) {
			return found{}, false
		}
		tried = append(tried, rel)
		st, err := os.Stat(l.abs(rel))
		if err != nil || !st.Mode().IsRegular() {
			return found{}, false
		}
		return found{Rel: rel, Abs: l.abs(rel), Size: st.Size(), Code: code}, true
	}
	if l.root == "" {
		return found{}, nil
	}
	rel := l.rel(p)
	if f, ok := try(rel, ""); ok {
		return f, tried
	}
	if strings.HasPrefix(rel, "07 Assets/") {
		if f, ok := try("08 Assets/"+strings.TrimPrefix(rel, "07 Assets/"), "remapped"); ok {
			return f, tried
		}
	}
	for _, c := range convention {
		if f, ok := try(l.rel(c), "found_by_convention"); ok {
			return f, tried
		}
	}
	return found{}, tried
}

// styleDirs are where a style's version folders live: the brand's Styles
// folder (research 02 §1.2) and a bare Styles/ (§7.4's wording).
func styleConvention(slug string, n int, name string) []string {
	v := "v" + itoa(n)
	return []string{"01 Brands/Brody Automates/Styles/" + slug + "/" + v + "/" + name, "Styles/" + slug + "/" + v + "/" + name}
}

func styleRootConvention(slug, name string) []string {
	return []string{"01 Brands/Brody Automates/Styles/" + slug + "/" + name, "Styles/" + slug + "/" + name}
}

// mediaPlan is one file a row needs, and how it lands.
type mediaPlan struct {
	Field    string
	Required bool
	Key      string // the storage key the row gets ("" when it gets none)
	Link     bool   // a Drive link, nothing copied
	Src      found
	copy     bool // apply copies it (it isn't already there)
}

// mediaCtx turns resolved files into keys under the run's --media mode.
type mediaCtx struct {
	ws    uuid.UUID
	mode  string // copy | link | none
	lib   library
	store *storage.Store
	rep   *Report
	ent   *Entity
	row   string
	ctx   context.Context
}

// plan resolves one file for a row (W09-44, W09-45): Finals and --media link
// get Drive keys from the xattr; the rest is copied under key. A missing
// required file skips the row; a missing optional one leaves the key null.
// It returns ok=false when the row can't be written.
func (m mediaCtx) plan(field, p string, required bool, key func(found) string, convention ...string) (mediaPlan, bool) {
	mp := mediaPlan{Field: field, Required: required}
	if m.mode == "none" {
		if p != "" || len(convention) > 0 {
			m.file(File{Field: field, Code: "skipped_no_media", Path: m.lib.rel(p)})
		}
		return mp, !required
	}
	f, tried := m.lib.resolve(p, convention...)
	if f.Rel == "" {
		if p == "" && len(convention) == 0 {
			return mp, !required
		}
		code := "missing_optional"
		if required {
			code = "missing_file"
		}
		m.file(File{Field: field, Code: code, Path: orDash(m.lib.rel(p)), Tried: tried})
		return mp, !required
	}
	if f.Code != "" {
		m.file(File{Field: field, Code: f.Code, Path: f.Rel, Tried: tried})
	}
	mp.Src = f
	if m.mode == "link" || strings.HasPrefix(f.Rel, finalsPrefix) {
		id := readDriveID(f.Abs)
		if !driveIDRe.MatchString(id) {
			m.rep.mu.Lock()
			m.rep.Media.DriveIDsNone++
			m.rep.mu.Unlock()
			code := "missing_optional"
			if required {
				code = "missing_file"
			}
			m.file(File{Field: field, Code: code, Path: f.Rel, Reason: "no_drive_id"})
			return mediaPlan{Field: field, Required: required}, !required
		}
		m.rep.mu.Lock()
		m.rep.Media.DriveIDsFound++
		m.rep.Media.FilesToLink++
		m.rep.mu.Unlock()
		mp.Link, mp.Key = true, studio.DriveKey(m.ws, id, path.Base(f.Rel))
		return mp, true
	}
	mp.Key = key(f)
	if m.store != nil {
		if o, err := m.store.Stat(m.ctx, mp.Key); err == nil && o.Size == f.Size {
			m.rep.mu.Lock()
			m.rep.Media.FilesSame++
			m.rep.mu.Unlock()
			return mp, true
		}
	}
	mp.copy = true
	m.rep.mu.Lock()
	m.rep.Media.FilesToCopy++
	m.rep.Media.BytesToCopy += f.Size
	m.rep.mu.Unlock()
	return mp, true
}

func (m mediaCtx) file(f File) {
	f.Row = m.row
	m.rep.mu.Lock()
	m.ent.Files = append(m.ent.Files, f)
	m.rep.mu.Unlock()
}

// copyFiles puts a row's files into storage before its row commits (outside
// any transaction), recording a storage usage row per write. Re-runs skip
// files already there at the same size (Store.Stat, in plan).
func copyFiles(ctx context.Context, d *platform.Deps, st *storage.Store, rep *Report, plans []mediaPlan) error {
	for _, mp := range plans {
		if !mp.copy || mp.Key == "" {
			continue
		}
		f, err := os.Open(mp.Src.Abs)
		if err != nil {
			return err
		}
		opt := storage.PutOptions{ContentType: storage.ContentTypeFor(mp.Src.Rel)}
		var obj storage.Object
		if mp.Src.Size > storage.MultipartPartSize {
			obj, err = st.PutMultipart(ctx, mp.Key, f, opt)
		} else {
			obj, err = st.Put(ctx, mp.Key, f, opt)
		}
		_ = f.Close()
		if err != nil {
			return err
		}
		rep.mu.Lock()
		rep.Media.Copied++
		rep.Media.BytesCopied += obj.Size
		rep.mu.Unlock()
		if u := usage.From(d); u != nil && obj.Size > 0 {
			if _, err := u.Record(ctx, platform.UsageEvent{Kind: platform.UsageStorage, Quantity: float64(obj.Size), Unit: "bytes",
				Module: studio.Module, JobID: "import:glados", ProviderRef: mp.Key}); err != nil {
				return err
			}
		}
	}
	return nil
}

// keyOf returns the key a plan gives the row (nil when none).
func keyOf(mp mediaPlan) *string {
	if mp.Key == "" {
		return nil
	}
	k := mp.Key
	return &k
}

func itoa(n int) string { return strconv.Itoa(n) }
