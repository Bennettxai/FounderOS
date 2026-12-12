package skills_test

import (
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/skills"
	"gopkg.in/yaml.v3"
)

// M08-B02: the parser, placement rules, the version sha and the GladOS
// ports (toKebabCase, deriveSkillName, proposePlacement).

func TestParseFrontmatterScalars(t *testing.T) {
	cases := map[string]struct{ doc, desc string }{
		"inline": {"---\nname: brand-voice\ndescription: Writes in the brand's voice\n---\nBody\n", "Writes in the brand's voice"},
		"quoted": {"---\nname: \"brand-voice\"\ndescription: \"Says: hello # not a comment\"\n---\nBody\n", "Says: hello # not a comment"},
		"single": {"---\nname: 'brand-voice'\ndescription: 'It''s quoted'\n---\n", "It's quoted"},
		"block":  {"---\nname: brand-voice\ndescription: |\n  Line one\n  line two\n---\nBody\n", "Line one\nline two"},
		"folded": {"---\nname: brand-voice\ndescription: >\n  Folded\n  text\n---\n", "Folded text"},
	}
	for name, c := range cases {
		fm, _, err := skills.ParseSkill(c.doc)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if fm.Name != "brand-voice" || fm.Description != c.desc {
			t.Fatalf("%s: got %q %q", name, fm.Name, fm.Description)
		}
	}
	fm, _, err := skills.ParseSkill("---\nname: a\ndescription: b\nbuilds_on: [Tone Guide, base]\nreads: [sales]\nowner: ops\ngroup: Marketing/Voice\n---\n")
	if err != nil {
		t.Fatal(err)
	}
	if strings.Join(fm.BuildsOn, ",") != "tone-guide,base" || strings.Join(fm.Reads, ",") != "sales" || fm.Group != "Marketing/Voice" || fm.Raw["owner"] != "ops" {
		t.Fatalf("optional keys %+v", fm)
	}
	for _, bad := range []string{
		"no frontmatter at all",
		"---\nname: x\n---\n",
		"---\ndescription: y\n---\n",
		"---\nname: [x\ndescription: y\n---\n",
		"---\nname: x\ndescription: y\nbuilds_on: {a: 1}\n---\n",
		"---\nname: x\ndescription: " + strings.Repeat("d", 1025) + "\n---\n",
	} {
		if _, _, err := skills.ParseSkill(bad); err == nil || !skills.IsInvalid(err) {
			t.Fatalf("accepted %q (%v)", bad, err)
		}
	}
}

func TestGroupFileWins(t *testing.T) {
	fm, _, _ := skills.ParseSkill("---\nname: a\ndescription: b\ngroup: Sales/Calls\n---\n")
	g := "Marketing / Voice\nignored second line\n"
	p, err := skills.ResolvePlacement(&g, fm)
	if err != nil || p.Domain != "Marketing" || p.Group != "Voice" {
		t.Fatalf("GROUP file: %+v %v", p, err)
	}
	p, _ = skills.ResolvePlacement(nil, fm)
	if p.Key() != "Sales/Calls" {
		t.Fatalf("frontmatter group: %+v", p)
	}
	none, _, _ := skills.ParseSkill("---\nname: a\ndescription: b\n---\n")
	p, _ = skills.ResolvePlacement(nil, none)
	if p.Key() != "General/Uncategorised" {
		t.Fatalf("default: %+v", p)
	}
	for _, bad := range []string{"NoSlash", "a/b/c", "/b", "a/"} {
		v := bad
		if _, err := skills.ResolvePlacement(&v, none); err == nil {
			t.Fatalf("GROUP %q accepted", bad)
		}
	}
}

func TestShaStableAcrossFileOrder(t *testing.T) {
	a := []skills.FileHash{{Path: "SKILL.md", SHA256: skills.HashBytes([]byte("x"))}, {Path: "GROUP", SHA256: skills.HashBytes([]byte("A/B\n"))}, {Path: "ref/a.md", SHA256: skills.HashBytes([]byte("r"))}}
	b := []skills.FileHash{a[2], a[0], a[1]}
	if skills.VersionSHA(a) != skills.VersionSHA(b) || len(skills.VersionSHA(a)) != 64 {
		t.Fatal("sha depends on order")
	}
	c := []skills.FileHash{a[0], a[1], {Path: "ref/b.md", SHA256: a[2].SHA256}}
	if skills.VersionSHA(a) == skills.VersionSHA(c) {
		t.Fatal("a renamed file kept the sha")
	}
	if skills.Short(skills.VersionSHA(a)) != skills.VersionSHA(a)[:12] {
		t.Fatal("short form")
	}
}

func TestKebabCases(t *testing.T) {
	for in, out := range map[string]string{
		"Brand Voice":                  "brand-voice",
		"  Café Crème!! ":              "cafe-creme",
		"Ünïcödé--Thing__2":            "unicode-thing-2",
		"---":                          "",
		"ALLCAPS and spaces":           "allcaps-and-spaces",
		strings.Repeat("ab", 40):       strings.Repeat("ab", 30),
		strings.Repeat("a", 59) + " b": strings.Repeat("a", 59),
	} {
		if got := skills.ToKebabCase(in); got != out {
			t.Fatalf("ToKebabCase(%q) = %q, want %q", in, got, out)
		}
	}
	if !skills.IsKebab("a-b-1") || skills.IsKebab("a--b") || skills.IsKebab("-a") || skills.IsKebab("A") {
		t.Fatal("IsKebab")
	}
}

func TestDeriveNameFallback(t *testing.T) {
	if got := skills.DeriveSkillName("Write the weekly investor update from our CRM and Stripe numbers"); got != "write-weekly-investor-update-crm" {
		t.Fatalf("derived %q", got)
	}
	if got := skills.DeriveSkillName("the and of to a"); got != "draft-skill" {
		t.Fatalf("fallback %q", got)
	}
	if got := skills.DeriveSkillName("Supercalifragilistic expialidocious extraordinarily comprehensive documentation"); len(got) > 40 || strings.HasSuffix(got, "-") {
		t.Fatalf("cut %q", got)
	}
}

func TestPlacementTiesAlphabetical(t *testing.T) {
	cat := []skills.CatalogSkill{
		{Slug: "cold-email", Name: "cold-email", Description: "Write cold email sequences", Domain: "Sales", Group: "Outbound"},
		{Slug: "email-copy", Name: "email-copy", Description: "Write email copy", Domain: "Marketing", Group: "Email"},
		{Slug: "deck", Name: "deck", Description: "Pitch deck slides", Domain: "Fundraising", Group: "Decks"},
		{Slug: "calls", Name: "calls", Description: "Discovery call notes", Domain: "Sales", Group: "Calls"},
	}
	got := skills.ProposePlacement("Draft an email sequence", cat)
	if len(got) != 3 || got[0].Key() != "Marketing/Email" || got[1].Key() != "Sales/Outbound" {
		t.Fatalf("ties: %+v", got)
	}
	got = skills.ProposePlacement("Pitch deck for investors", cat)
	if got[0].Key() != "Fundraising/Decks" {
		t.Fatalf("best: %+v", got)
	}
	got = skills.ProposePlacement("zebra quantum", cat)
	if got[0].Key() != "General/Uncategorised" || len(got) != 3 || got[1].Key() != "Fundraising/Decks" {
		t.Fatalf("no overlap: %+v", got)
	}
}

func TestEmptyCatalogGeneral(t *testing.T) {
	got := skills.ProposePlacement("Write the weekly update", nil)
	if len(got) != 1 || got[0].Key() != "General/Uncategorised" {
		t.Fatalf("empty catalogue: %+v", got)
	}
}

// The draft's description is JSON-quoted, which YAML reads back exactly
// (TestDescriptionJSONQuoted exercises it through the API too).
func TestDraftQuotesParse(t *testing.T) {
	desc := `"Quoted": colon: and # hash, 'single' \ backslash`
	doc := skills.DraftSkill("x", desc)
	var fm map[string]any
	parts := strings.SplitN(doc, "---\n", 3)
	if err := yaml.Unmarshal([]byte(parts[1]), &fm); err != nil || fm["description"] != desc {
		t.Fatalf("round trip %v %q", err, fm["description"])
	}
	if !strings.Contains(doc, skills.DraftLine) {
		t.Fatal("no Draft line")
	}
	out, err := skills.SetDescription(doc, "New: one")
	if err != nil {
		t.Fatal(err)
	}
	f2, _, err := skills.ParseSkill(out)
	if err != nil || f2.Description != "New: one" || f2.Name != "x" || !strings.Contains(out, skills.DraftLine) {
		t.Fatalf("SetDescription %v %+v\n%s", err, f2, out)
	}
}

func TestCleanPath(t *testing.T) {
	for _, ok := range []string{"SKILL.md", "ref/a.md", "a b/c.txt"} {
		if _, err := skills.CleanPath(ok); err != nil {
			t.Fatalf("%q refused: %v", ok, err)
		}
	}
	for _, bad := range []string{"", "/etc/passwd", "../x", "a/../../x", "a//b", "a\\b", "a\x00b", "C:/x", strings.Repeat("a", 256), "./a"} {
		if _, err := skills.CleanPath(bad); err == nil {
			t.Fatalf("%q accepted", bad)
		}
	}
}
