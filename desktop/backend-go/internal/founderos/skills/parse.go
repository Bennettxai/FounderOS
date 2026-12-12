package skills

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"regexp"
	"sort"
	"strings"
	"unicode"

	"golang.org/x/text/runes"
	"golang.org/x/text/transform"
	"golang.org/x/text/unicode/norm"
	"gopkg.in/yaml.v3"
)

// Pure SKILL.md rules (§6.1, ported from GladOS lib/skills-catalog.ts as
// behaviour and numbers): frontmatter parsing, placement, the version sha,
// toKebabCase, deriveSkillName and proposePlacement. Nothing here touches
// the database, storage or OE.

const (
	SkillFile = "SKILL.md"
	GroupFile = "GROUP"

	MaxSlug        = 60
	MaxName        = 64
	MaxDescription = 1024
	MaxPart        = 60 // a Domain or Group
	MaxBodyBytes   = 200 << 10
	MaxDerivedName = 40

	DefaultDomain = "General"
	DefaultGroup  = "Uncategorised"
	DraftLine     = "Draft: flesh this out before first use."
)

var kebabRe = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

// IsKebab reports whether s is a valid slug.
func IsKebab(s string) bool { return len(s) <= MaxSlug && kebabRe.MatchString(s) }

var nonAlnum = regexp.MustCompile(`[^a-z0-9]+`)

// ToKebabCase is GladOS's toKebabCase: NFKD, strip accents, lowercase,
// non-alphanumerics to "-", trim, cut at 60.
func ToKebabCase(s string) string {
	t := transform.Chain(norm.NFKD, runes.Remove(runes.In(unicode.Mn)))
	out, _, err := transform.String(t, s)
	if err != nil {
		out = s
	}
	out = strings.ToLower(out)
	out = nonAlnum.ReplaceAllString(out, "-")
	out = strings.Trim(out, "-")
	return cutKebab(out, MaxSlug)
}

func cutKebab(s string, n int) string {
	if len(s) > n {
		s = s[:n]
	}
	return strings.Trim(s, "-")
}

// stopwords are dropped from names and placement tokens.
var stopwords = map[string]bool{}

func init() {
	for _, w := range strings.Fields(`a an and are as at be been but by can could did do does for from had has have how i if in into is it its
		itself me my of on or our ours so than that the their them then there these they this those to too us was we were what when where which
		while who whom why will with would you your yours about after again all also any because before being below between both down during
		each few further here just more most no nor not now off once only other out over own same should some such through under until up very
		skill skills use uses using used make makes help helps new get gets want wants need needs`) {
		stopwords[w] = true
	}
}

var wordRe = regexp.MustCompile(`[\p{L}\p{N}]+`)

// words splits s into lowercase, accent-free words.
func words(s string) []string {
	k := ToKebabCaseNoCut(s)
	if k == "" {
		return nil
	}
	return strings.Split(k, "-")
}

// ToKebabCaseNoCut is ToKebabCase without the 60-char cut (for tokenising).
func ToKebabCaseNoCut(s string) string {
	t := transform.Chain(norm.NFKD, runes.Remove(runes.In(unicode.Mn)))
	out, _, err := transform.String(t, s)
	if err != nil {
		out = s
	}
	out = strings.ToLower(out)
	out = strings.Join(wordRe.FindAllString(out, -1), "-")
	return nonAlnum.ReplaceAllString(out, "-")
}

// DeriveSkillName is GladOS's deriveSkillName: the first 5 non-stopword
// words, kebab, cut at 40; draft-skill when nothing is left.
func DeriveSkillName(description string) string {
	var keep []string
	for _, w := range words(description) {
		if w == "" || stopwords[w] {
			continue
		}
		keep = append(keep, w)
		if len(keep) == 5 {
			break
		}
	}
	name := cutKebab(ToKebabCase(strings.Join(keep, " ")), MaxDerivedName)
	if name == "" {
		return "draft-skill"
	}
	return name
}

// tokens are placement tokens: words over 2 chars, stopwords removed.
func tokens(s string) map[string]bool {
	out := map[string]bool{}
	for _, w := range words(s) {
		if len(w) > 2 && !stopwords[w] {
			out[w] = true
		}
	}
	return out
}

// Placement is where a skill sits: Domain/Group, plus the full path with its
// name when a name is known.
type Placement struct {
	Domain string `json:"domain"`
	Group  string `json:"group"`
	Path   string `json:"path"`
}

// Key is "Domain/Group".
func (p Placement) Key() string { return p.Domain + "/" + p.Group }

// CatalogSkill is one current skill as propose sees it.
type CatalogSkill struct {
	Slug, Name, Description, Domain, Group string
}

// ProposePlacement is GladOS's proposePlacement: token overlap between the
// description and each Domain/Group corpus (its names, descriptions and the
// group's own words), ties alphabetical, up to 3. An empty catalogue, or no
// overlap at all, proposes General/Uncategorised first.
func ProposePlacement(description string, catalog []CatalogSkill) []Placement {
	want := tokens(description)
	type grp struct {
		domain, group string
		corpus        map[string]bool
	}
	groups := map[string]*grp{}
	for _, s := range catalog {
		k := s.Domain + "/" + s.Group
		g := groups[k]
		if g == nil {
			g = &grp{domain: s.Domain, group: s.Group, corpus: map[string]bool{}}
			for t := range tokens(s.Domain + " " + s.Group) {
				g.corpus[t] = true
			}
			groups[k] = g
		}
		for t := range tokens(s.Slug + " " + s.Name + " " + s.Description) {
			g.corpus[t] = true
		}
	}
	type scored struct {
		key   string
		g     *grp
		score int
	}
	var all []scored
	for k, g := range groups {
		n := 0
		for t := range want {
			if g.corpus[t] {
				n++
			}
		}
		all = append(all, scored{k, g, n})
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].score != all[j].score {
			return all[i].score > all[j].score
		}
		return all[i].key < all[j].key
	})
	var out []Placement
	if len(all) == 0 || all[0].score == 0 {
		out = append(out, Placement{Domain: DefaultDomain, Group: DefaultGroup})
	}
	for _, s := range all {
		if len(out) == 3 {
			break
		}
		if s.g.domain == DefaultDomain && s.g.group == DefaultGroup && len(out) > 0 && out[0].Key() == s.key {
			continue
		}
		out = append(out, Placement{Domain: s.g.domain, Group: s.g.group})
	}
	return out
}

// ---- frontmatter ----

// Frontmatter is a parsed SKILL.md header. Raw keeps every key (unknown
// ones included) for the version's frontmatter column.
type Frontmatter struct {
	Name        string
	Description string
	BuildsOn    []string
	Reads       []string
	Group       string
	Raw         map[string]any
}

// ErrInvalid is a SKILL.md or GROUP problem, with the reason in its text.
type ErrInvalid struct{ Reason string }

func (e *ErrInvalid) Error() string { return e.Reason }

func invalid(f string, a ...any) error { return &ErrInvalid{Reason: fmt.Sprintf(f, a...)} }

// IsInvalid reports whether err is a SKILL.md problem.
func IsInvalid(err error) bool {
	var e *ErrInvalid
	return errors.As(err, &e)
}

// splitFrontmatter returns the YAML between a first line "---" and the next
// "---" line, and the body after it.
func splitFrontmatter(doc string) (string, string, bool) {
	doc = strings.TrimPrefix(doc, "\ufeff")
	lines := strings.SplitAfter(doc, "\n")
	if len(lines) == 0 || strings.TrimRight(lines[0], "\r\n") != "---" {
		return "", doc, false
	}
	for i := 1; i < len(lines); i++ {
		if strings.TrimRight(lines[i], "\r\n \t") == "---" {
			return strings.Join(lines[1:i], ""), strings.Join(lines[i+1:], ""), true
		}
	}
	return "", doc, false
}

// ParseSkill parses a SKILL.md (§6.1). name and description are required;
// builds_on and reads are lists of slugs; group is "Domain/Group".
func ParseSkill(doc string) (Frontmatter, string, error) {
	var fm Frontmatter
	if len(doc) > MaxBodyBytes {
		return fm, "", invalid("SKILL.md is over 200 KB")
	}
	head, body, ok := splitFrontmatter(doc)
	if !ok {
		return fm, "", invalid("SKILL.md needs YAML frontmatter between a first line --- and a closing ---")
	}
	raw := map[string]any{}
	if strings.TrimSpace(head) != "" {
		if err := yaml.Unmarshal([]byte(head), &raw); err != nil {
			return fm, "", invalid("the frontmatter isn't valid YAML: %s", yamlReason(err))
		}
	}
	if raw == nil {
		raw = map[string]any{}
	}
	fm.Raw = jsonSafe(raw).(map[string]any)
	str := func(k string) (string, error) {
		v, ok := raw[k]
		if !ok || v == nil {
			return "", nil
		}
		s, ok := v.(string)
		if !ok {
			return "", invalid("frontmatter %s must be text", k)
		}
		return strings.TrimSpace(s), nil
	}
	var err error
	if fm.Name, err = str("name"); err != nil {
		return fm, "", err
	}
	if fm.Description, err = str("description"); err != nil {
		return fm, "", err
	}
	if fm.Group, err = str("group"); err != nil {
		return fm, "", err
	}
	switch {
	case fm.Name == "":
		return fm, "", invalid("frontmatter name is required")
	case len([]rune(fm.Name)) > MaxName:
		return fm, "", invalid("frontmatter name is over %d characters", MaxName)
	case fm.Description == "":
		return fm, "", invalid("frontmatter description is required")
	case len([]rune(fm.Description)) > MaxDescription:
		return fm, "", invalid("frontmatter description is over %d characters", MaxDescription)
	}
	list := func(k string) ([]string, error) {
		v, ok := raw[k]
		if !ok || v == nil {
			return nil, nil
		}
		var items []any
		switch x := v.(type) {
		case []any:
			items = x
		case string:
			items = []any{x}
		default:
			return nil, invalid("frontmatter %s must be a list of slugs", k)
		}
		var out []string
		seen := map[string]bool{}
		for _, it := range items {
			s, ok := it.(string)
			if !ok || strings.TrimSpace(s) == "" {
				return nil, invalid("frontmatter %s must be a list of slugs", k)
			}
			s = strings.TrimSpace(s)
			if !seen[s] {
				seen[s] = true
				out = append(out, s)
			}
		}
		return out, nil
	}
	if fm.BuildsOn, err = list("builds_on"); err != nil {
		return fm, "", err
	}
	for i, s := range fm.BuildsOn {
		fm.BuildsOn[i] = ToKebabCase(s)
	}
	if fm.Reads, err = list("reads"); err != nil {
		return fm, "", err
	}
	return fm, body, nil
}

func yamlReason(err error) string {
	s := err.Error()
	s = strings.TrimPrefix(s, "yaml: ")
	if len(s) > 200 {
		s = s[:200]
	}
	return s
}

// jsonSafe turns yaml.v3 values (map[string]any with nested any) into values
// encoding/json accepts (it already decodes mappings with string keys as
// map[string]any; other key types become strings).
func jsonSafe(v any) any {
	switch x := v.(type) {
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, e := range x {
			out[k] = jsonSafe(e)
		}
		return out
	case map[any]any:
		out := make(map[string]any, len(x))
		for k, e := range x {
			out[fmt.Sprint(k)] = jsonSafe(e)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, e := range x {
			out[i] = jsonSafe(e)
		}
		return out
	default:
		return x
	}
}

// ParsePlacement reads "Domain/Group": exactly one "/", both parts present,
// each at most 60 chars.
func ParsePlacement(v string) (Placement, error) {
	v = strings.TrimSpace(v)
	parts := strings.Split(v, "/")
	if len(parts) != 2 {
		return Placement{}, invalid("a group must be Domain/Group with exactly one /, not %q", clip(v, 80))
	}
	d, g := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	if err := checkPart("Domain", d); err != nil {
		return Placement{}, err
	}
	if err := checkPart("Group", g); err != nil {
		return Placement{}, err
	}
	return Placement{Domain: d, Group: g}, nil
}

func checkPart(what, v string) error {
	switch {
	case v == "":
		return invalid("%s is required", what)
	case len([]rune(v)) > MaxPart:
		return invalid("%s is over %d characters", what, MaxPart)
	case strings.Contains(v, "/"):
		return invalid("%s can't contain /", what)
	case strings.ContainsAny(v, "\r\n\x00"):
		return invalid("%s must be one line", what)
	}
	return nil
}

// ResolvePlacement is §6.1's order: the GROUP file's first line, else the
// frontmatter group, else General/Uncategorised.
func ResolvePlacement(groupFile *string, fm Frontmatter) (Placement, error) {
	if groupFile != nil {
		first := strings.SplitN(strings.ReplaceAll(*groupFile, "\r\n", "\n"), "\n", 2)[0]
		if strings.TrimSpace(first) != "" {
			return ParsePlacement(first)
		}
	}
	if fm.Group != "" {
		return ParsePlacement(fm.Group)
	}
	return Placement{Domain: DefaultDomain, Group: DefaultGroup}, nil
}

// ---- version sha ----

// FileHash is one file's path and content hash.
type FileHash struct {
	Path   string
	SHA256 string
}

// HashBytes is the hex SHA-256 of b.
func HashBytes(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

// VersionSHA is §4's version sha: SHA-256 over the files sorted by path,
// each contributing path, NUL, the hex SHA-256 of its content and "\n".
func VersionSHA(files []FileHash) string {
	fs := append([]FileHash(nil), files...)
	sort.Slice(fs, func(i, j int) bool { return fs[i].Path < fs[j].Path })
	h := sha256.New()
	for _, f := range fs {
		h.Write([]byte(f.Path))
		h.Write([]byte{0})
		h.Write([]byte(f.SHA256))
		h.Write([]byte{'\n'})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// Short is the 12-char form the UI shows.
func Short(sha string) string {
	if len(sha) > 12 {
		return sha[:12]
	}
	return sha
}

// ---- generated drafts ----

// quote writes s JSON-quoted, which is a valid YAML double-quoted scalar, so
// ": ", " #" and leading quotes can't break the frontmatter (§6.1).
func quote(s string) string {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	return strings.TrimRight(b.String(), "\n")
}

// DraftSkill is the builder's SKILL.md (§6.2): frontmatter name and
// description, then the description, a blank line and the Draft line.
func DraftSkill(slug, description string) string {
	return "---\nname: " + slug + "\ndescription: " + quote(description) + "\n---\n\n" + description + "\n\n" + DraftLine + "\n"
}

// GroupLine is a GROUP file's content.
func GroupLine(p Placement) string { return p.Domain + "/" + p.Group + "\n" }

// SetDescription rewrites the frontmatter description of doc, keeping the
// other keys and the body.
func SetDescription(doc, description string) (string, error) {
	head, body, ok := splitFrontmatter(doc)
	if !ok {
		return "", invalid("SKILL.md has no frontmatter")
	}
	var n yaml.Node
	if err := yaml.Unmarshal([]byte(head), &n); err != nil {
		return "", invalid("the frontmatter isn't valid YAML: %s", yamlReason(err))
	}
	if len(n.Content) == 0 || n.Content[0].Kind != yaml.MappingNode {
		return "", invalid("the frontmatter isn't a mapping")
	}
	m := n.Content[0]
	set := false
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value == "description" {
			m.Content[i+1] = &yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: description, Style: yaml.DoubleQuotedStyle}
			set = true
		}
	}
	if !set {
		m.Content = append(m.Content, &yaml.Node{Kind: yaml.ScalarNode, Value: "description"},
			&yaml.Node{Kind: yaml.ScalarNode, Tag: "!!str", Value: description, Style: yaml.DoubleQuotedStyle})
	}
	var out bytes.Buffer
	enc := yaml.NewEncoder(&out)
	enc.SetIndent(2)
	if err := enc.Encode(&n); err != nil {
		return "", err
	}
	_ = enc.Close()
	return "---\n" + out.String() + "---\n" + body, nil
}

// ---- file paths ----

// CleanPath checks a skill-relative file path (§6.7): relative, no "..",
// no NUL or backslash, at most 255 chars, no empty segment.
func CleanPath(p string) (string, error) {
	switch {
	case p == "":
		return "", invalid("a file has no path")
	case len(p) > 255:
		return "", invalid("a file path is over 255 characters")
	case strings.ContainsAny(p, "\x00\\"):
		return "", invalid("a file path has a NUL or a backslash")
	case strings.HasPrefix(p, "/") || (len(p) > 1 && p[1] == ':'):
		return "", invalid("a file path is absolute: %s", clip(p, 80))
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return "", invalid("a file path climbs out with ..: %s", clip(p, 80))
		}
	}
	c := path.Clean(p)
	if c != p || c == "." {
		return "", invalid("a file path isn't clean: %s", clip(p, 80))
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return "", invalid("a file path has a control character")
		}
	}
	return c, nil
}

func clip(s string, n int) string {
	if len([]rune(s)) <= n {
		return s
	}
	return string([]rune(s)[:n])
}
