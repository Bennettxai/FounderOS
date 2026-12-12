package settings

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// ---- appearance ----

var (
	grounds = []string{"white", "grey", "black", "dots", "system"}
	accents = []string{"ice", "lime", "ember", "mint"}
	prefs   = []string{"auto", "full", "reduced"}
)

// DefaultAppearance is what a user sees before choosing.
var DefaultAppearance = Appearance{Ground: "system", Accent: "ice", Transparency: "auto", Motion: "auto"}

const appearanceKey = "fos_appearance"

// normaliseAppearance fills gaps with defaults; strict refuses bad values.
func normaliseAppearance(a Appearance, strict bool) (Appearance, error) {
	if a.Ground == "auto" {
		a.Ground = "system" // the library's name for it (M12 Q6)
	}
	check := func(v *string, allowed []string, def, what string) error {
		if *v == "" && !strict {
			*v = def
			return nil
		}
		if !slices.Contains(allowed, *v) {
			if strict {
				return platform.BadRequest("invalid_appearance", fmt.Sprintf("%s must be one of %s.", what, strings.Join(allowed, ", ")))
			}
			*v = def
		}
		return nil
	}
	for _, c := range []struct {
		v       *string
		allowed []string
		def     string
		what    string
	}{
		{&a.Ground, grounds, DefaultAppearance.Ground, "ground"},
		{&a.Accent, accents, DefaultAppearance.Accent, "accent"},
		{&a.Transparency, prefs, DefaultAppearance.Transparency, "transparency"},
		{&a.Motion, prefs, DefaultAppearance.Motion, "motion"},
	} {
		if err := check(c.v, c.allowed, c.def, c.what); err != nil {
			return a, err
		}
	}
	return a, nil
}

// GetAppearance is GET /settings/appearance (the caller's own).
func (s *Service) GetAppearance(ctx context.Context) (Appearance, error) {
	a := DefaultAppearance
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		b, err := mySetting(ctx, tx, appearanceKey)
		if err != nil || len(b) == 0 {
			return err
		}
		var stored Appearance
		if json.Unmarshal(b, &stored) == nil {
			a, _ = normaliseAppearance(stored, false)
		}
		return nil
	})
	return a, err
}

// PutAppearance is PUT /settings/appearance. The handler sets the cookie mirror.
func (s *Service) PutAppearance(ctx context.Context, in Appearance) (Appearance, error) {
	a, err := normaliseAppearance(in, true)
	if err != nil {
		return a, err
	}
	b, _ := json.Marshal(a)
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error { return putMySetting(ctx, tx, appearanceKey, b) })
	return a, err
}

// ---- modules ----

// demoOffModules are off, and can't be switched on, in the demo workspace
// (W13-40, SEC-10; platform.DemoOffModules).
var demoOffModules = platform.DemoOffModules

// ListModules is GET /settings/modules, in sidebar order.
func (s *Service) ListModules(ctx context.Context) ([]ModuleSwitch, error) {
	ws := scope(ctx).WorkspaceID
	var out []ModuleSwitch
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		sw, err := moduleSwitches(ctx, tx, ws)
		if err != nil {
			return err
		}
		demo := scope(ctx).Demo
		for _, m := range platform.Modules {
			on, set := sw[m]
			locked := platform.LockedModules[m]
			if demo && demoOffModules[m] {
				out = append(out, ModuleSwitch{Module: m, Enabled: false, Locked: true})
				continue
			}
			out = append(out, ModuleSwitch{Module: m, Enabled: locked || !set || on, Locked: locked})
		}
		return nil
	})
	return out, err
}

// SetModule is PUT /settings/modules/:module. Turning one off keeps its data.
func (s *Service) SetModule(ctx context.Context, module string, enabled bool) (ModuleSwitch, error) {
	sc := scope(ctx)
	if !platform.KnownModule(module) {
		return ModuleSwitch{}, platform.NotFound()
	}
	if platform.LockedModules[module] {
		return ModuleSwitch{}, platform.Conflict("module_locked", "Home, Settings and Connections are always on.")
	}
	if sc.Demo && demoOffModules[module] {
		return ModuleSwitch{}, platform.Conflict("module_locked", "The Desktop and Canopy aren't part of the demo workspace.")
	}
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if err := putModule(ctx, tx, sc.WorkspaceID, module, enabled, sc.UserID); err != nil {
			return err
		}
		verb := "switched off (its data is kept)"
		if enabled {
			verb = "switched on"
		}
		return s.activity(ctx, tx, "module_toggled", "module", module, fmt.Sprintf("%s %s", module, verb), map[string]any{"module": module, "enabled": enabled})
	})
	if err != nil {
		return ModuleSwitch{}, err
	}
	platform.ForgetModules(sc.WorkspaceID)
	return ModuleSwitch{Module: module, Enabled: enabled}, nil
}

// ---- departments ----

var slugUnsafe = regexp.MustCompile(`[^a-z0-9]+`)

// Slugify makes a department slug from its name: lowercase ASCII letters and
// digits joined by hyphens, at most 64 characters. Accented letters lose
// their accent (é is e); other scripts are dropped.
func Slugify(name string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(name) {
		if f, ok := foldAccent[r]; ok {
			b.WriteRune(f)
			continue
		}
		b.WriteRune(r)
	}
	s := strings.Trim(slugUnsafe.ReplaceAllString(b.String(), "-"), "-")
	if len(s) > 64 {
		s = strings.TrimRight(s[:64], "-")
	}
	return s
}

var foldAccent = func() map[rune]rune {
	m := map[rune]rune{}
	for base, set := range map[rune]string{
		'a': "àáâãäåā", 'c': "çćč", 'e': "èéêëēėę", 'i': "ìíîïī", 'n': "ñń",
		'o': "òóôõöøō", 'u': "ùúûüū", 'y': "ýÿ", 's': "śš", 'z': "źżž",
	} {
		for _, r := range set {
			m[r] = base
		}
	}
	return m
}()

func validColour(c *string) error {
	if c != nil && !slices.Contains(DepartmentColours, *c) {
		return platform.BadRequest("invalid_colour", "Colour must be one of chart-1 to chart-5.")
	}
	return nil
}

func validDeptName(n string) (string, error) {
	n = strings.TrimSpace(n)
	if n == "" || utf8.RuneCountInString(n) > 80 {
		return "", platform.BadRequest("invalid_name", "A department name is 1 to 80 characters.")
	}
	return n, nil
}

func validTagline(t *string) (*string, error) {
	t = trimPtr(t)
	if t != nil && utf8.RuneCountInString(*t) > 200 {
		return nil, platform.BadRequest("invalid_tagline", "A tagline can be at most 200 characters.")
	}
	return t, nil
}

func (s *Service) departmentRefs(ctx context.Context, id uuid.UUID) (int, string, error) {
	s.mu.RLock()
	refs := append([]DepartmentRefs(nil), s.refs...)
	s.mu.RUnlock()
	total := 0
	var parts []string
	for _, r := range refs {
		n, err := r.Count(ctx, id)
		if err != nil {
			return 0, "", err
		}
		if n > 0 {
			total += n
			parts = append(parts, fmt.Sprintf("%d %s", n, r.Noun))
		}
	}
	return total, strings.Join(parts, " and "), nil
}

// ListDepartments is GET /settings/departments, in position order.
func (s *Service) ListDepartments(ctx context.Context) ([]Department, error) {
	ws := scope(ctx).WorkspaceID
	var out []Department
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ds, err := listDepartments(ctx, tx, ws)
		if err != nil {
			return err
		}
		for i := range ds {
			if ds[i].Refs, _, err = s.departmentRefs(ctx, ds[i].ID); err != nil {
				return err
			}
		}
		out = ds
		return nil
	})
	if out == nil {
		out = []Department{}
	}
	return out, err
}

// CreateDepartment is POST /settings/departments. The slug comes from the
// name, is unique and never changes; at most 24 departments.
func (s *Service) CreateDepartment(ctx context.Context, in DepartmentInput) (Department, error) {
	sc := scope(ctx)
	if in.Name == nil {
		return Department{}, platform.BadRequest("invalid_name", "A department needs a name.")
	}
	name, err := validDeptName(*in.Name)
	if err != nil {
		return Department{}, err
	}
	tagline, err := validTagline(in.Tagline)
	if err != nil {
		return Department{}, err
	}
	if in.ColourToken == nil {
		return Department{}, platform.BadRequest("invalid_colour", "Pick a colour (chart-1 to chart-5).")
	}
	if err := validColour(in.ColourToken); err != nil {
		return Department{}, err
	}
	slug := Slugify(name)
	if slug == "" {
		return Department{}, platform.BadRequest("invalid_name", "A department name needs at least one letter or digit.")
	}
	var out Department
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		n, maxPos, taken, err := departmentStats(ctx, tx, sc.WorkspaceID, slug)
		if err != nil {
			return err
		}
		if n >= MaxDepartments {
			return platform.Conflict("department_limit", fmt.Sprintf("A workspace can have at most %d departments.", MaxDepartments))
		}
		if taken {
			return platform.Conflict("slug_taken", fmt.Sprintf("A department called %q already exists.", name))
		}
		out, err = insertDepartment(ctx, tx, sc.WorkspaceID, name, slug, tagline, in.ColourToken, maxPos+1)
		if err != nil {
			return err
		}
		s.forgetSetup(sc.WorkspaceID)
		return s.activity(ctx, tx, "department_created", "department", out.ID.String(), "Department "+name+" created", nil)
	})
	return out, err
}

// UpdateDepartment is PATCH /settings/departments/:id. The slug never changes.
func (s *Service) UpdateDepartment(ctx context.Context, id uuid.UUID, in DepartmentInput, present map[string]bool) (Department, error) {
	sc := scope(ctx)
	var out Department
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		d, err := getDepartment(ctx, tx, sc.WorkspaceID, id)
		if isNoRows(err) {
			return platform.NotFound()
		}
		if err != nil {
			return err
		}
		if in.Name != nil {
			if d.Name, err = validDeptName(*in.Name); err != nil {
				return err
			}
		}
		if in.Tagline != nil || present["tagline"] {
			if d.Tagline, err = validTagline(in.Tagline); err != nil {
				return err
			}
		}
		if in.ColourToken != nil {
			if err := validColour(in.ColourToken); err != nil {
				return err
			}
			d.ColourToken = in.ColourToken
		}
		out, err = updateDepartment(ctx, tx, sc.WorkspaceID, d)
		if err != nil {
			return err
		}
		out.Refs, _, err = s.departmentRefs(ctx, id)
		if err != nil {
			return err
		}
		return s.activity(ctx, tx, "department_updated", "department", id.String(), "Department "+out.Name+" updated", nil)
	})
	return out, err
}

// ReorderDepartments is POST /settings/departments/reorder: every id once.
func (s *Service) ReorderDepartments(ctx context.Context, ids []uuid.UUID) ([]Department, error) {
	sc := scope(ctx)
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ds, err := listDepartments(ctx, tx, sc.WorkspaceID)
		if err != nil {
			return err
		}
		have := map[uuid.UUID]bool{}
		for _, d := range ds {
			have[d.ID] = true
		}
		seen := map[uuid.UUID]bool{}
		for _, id := range ids {
			if !have[id] || seen[id] {
				return platform.BadRequest("invalid_order", "Send every department id exactly once.")
			}
			seen[id] = true
		}
		if len(seen) != len(have) {
			return platform.BadRequest("invalid_order", "Send every department id exactly once.")
		}
		if err := setDepartmentPositions(ctx, tx, sc.WorkspaceID, ids); err != nil {
			return err
		}
		return s.activity(ctx, tx, "department_reordered", "workspace", sc.WorkspaceID.String(), "Departments reordered", nil)
	})
	if err != nil {
		return nil, err
	}
	return s.ListDepartments(ctx)
}

// DeleteDepartment is DELETE /settings/departments/:id (destroy). A
// department something still points at is a 409 with what to move first.
func (s *Service) DeleteDepartment(ctx context.Context, id uuid.UUID, confirm bool) error {
	sc := scope(ctx)
	return s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		d, err := getDepartment(ctx, tx, sc.WorkspaceID, id)
		if isNoRows(err) {
			return platform.NotFound()
		}
		if err != nil {
			return err
		}
		n, what, err := s.departmentRefs(ctx, id)
		if err != nil {
			return err
		}
		if n > 0 {
			return platform.Conflict("department_referenced", "Move its "+what+" first.").WithDetail(map[string]any{"refs": n})
		}
		if !confirm {
			return platform.ConfirmRequired(fmt.Sprintf("Delete the %s department? This can't be undone.", d.Name))
		}
		if _, err := deleteDepartment(ctx, tx, sc.WorkspaceID, id); err != nil {
			return err
		}
		s.forgetSetup(sc.WorkspaceID)
		return s.activity(ctx, tx, "department_deleted", "department", id.String(), "Department "+d.Name+" deleted", nil)
	})
}
