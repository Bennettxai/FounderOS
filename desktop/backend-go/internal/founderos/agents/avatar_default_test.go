package agents

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// W05-01, W05-10: the catalog copy, and the default mapping shared with the
// web (web/src/avatars/default.ts). No database.

// repoFile is a path from the repo root (the package dir is
// desktop/backend-go/internal/founderos/agents).
func repoFile(parts ...string) string {
	return filepath.Join(append([]string{"..", "..", "..", "..", ".."}, parts...)...)
}

const avatarGeneratedNote = "by scripts/fos/avatars/sync-catalog.mjs from web/src/avatars/catalog.json; do not edit"

// TestAvatarCatalogInSync: the embedded copy is what
// scripts/fos/avatars/sync-catalog.mjs writes from web/src/avatars/catalog.json,
// byte for byte (as its --check does) and by value, and it has 12 characters
// with unique keys.
func TestAvatarCatalogInSync(t *testing.T) {
	web, err := os.ReadFile(repoFile("web", "src", "avatars", "catalog.json"))
	if err != nil {
		t.Fatal(err)
	}
	goCopy, err := os.ReadFile("avatar_catalog.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(goCopy, avatarCatalogJSON) {
		t.Fatal("the embedded catalog differs from avatar_catalog.json on disk")
	}

	// By value: the copy is the source plus the _generated note.
	var src, cp map[string]any
	if err := json.Unmarshal(web, &src); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(goCopy, &cp); err != nil {
		t.Fatal(err)
	}
	if cp["_generated"] != avatarGeneratedNote {
		t.Errorf("_generated = %v, want %q", cp["_generated"], avatarGeneratedNote)
	}
	delete(cp, "_generated")
	if !reflect.DeepEqual(src, cp) {
		t.Fatal("avatar_catalog.json is stale: run node scripts/fos/avatars/sync-catalog.mjs")
	}

	// Byte for byte: JSON.stringify({_generated, ...catalog}, null, 2) + "\n".
	var compact bytes.Buffer
	if err := json.Compact(&compact, web); err != nil {
		t.Fatal(err)
	}
	note, _ := json.Marshal(avatarGeneratedNote)
	body := compact.Bytes()
	joined := append([]byte(`{"_generated":`+string(note)), func() []byte {
		if string(body) == "{}" {
			return []byte("}")
		}
		return append([]byte(","), body[1:]...)
	}()...)
	var want bytes.Buffer
	if err := json.Indent(&want, joined, "", "  "); err != nil {
		t.Fatal(err)
	}
	want.WriteByte('\n')
	if !bytes.Equal(want.Bytes(), goCopy) {
		t.Fatal("avatar_catalog.json differs from what sync-catalog.mjs writes: run node scripts/fos/avatars/sync-catalog.mjs")
	}

	// The set: 12 characters, unique keys, and the parse the service uses.
	c, err := parseAvatarCatalog(goCopy)
	if err != nil {
		t.Fatal(err)
	}
	keys := map[string]bool{}
	for _, ch := range c.Catalog().Characters {
		if keys[ch.Key] {
			t.Errorf("character %s twice", ch.Key)
		}
		keys[ch.Key] = true
	}
	if len(keys) != 12 || len(c.file.Characters) != 12 {
		t.Errorf("%d unique characters, want 12", len(keys))
	}
	for _, k := range []string{"pip", "juno", "bolt", "fern", "moss", "nova", "kit", "drift", "orbit", "quill", "ember", "tock"} {
		if !keys[k] {
			t.Errorf("character %s missing", k)
		}
	}
	if c.file.Version < 1 || len(c.Catalog().Palettes) == 0 {
		t.Errorf("version %d, %d palettes", c.file.Version, len(c.Catalog().Palettes))
	}

	// The parser refuses a broken catalog rather than serving it.
	for name, bad := range map[string]string{
		"repeated character": `{"version":1,"palettes":[{"key":"cat-1"}],"accessories":[],"characters":[{"key":"pip","name":"Pip"},{"key":"pip","name":"Pip"}]}`,
		"unknown accessory":  `{"version":1,"palettes":[{"key":"cat-1"}],"accessories":[],"characters":[{"key":"pip","name":"Pip","accessories":["cap"]}]}`,
		"bad palette":        `{"version":1,"palettes":[{"key":"red"}],"accessories":[],"characters":[{"key":"pip","name":"Pip"}]}`,
		"bad built-in":       `{"version":1,"palettes":[{"key":"cat-1"}],"accessories":[],"characters":[{"key":"pip","name":"Pip"}],"builtins":{"conductor":{"character":"orbit","palette":"cat-1"}}}`,
		"no version":         `{"palettes":[{"key":"cat-1"}],"accessories":[],"characters":[{"key":"pip","name":"Pip"}]}`,
	} {
		if _, err := parseAvatarCatalog([]byte(bad)); err == nil {
			t.Errorf("%s: parsed", name)
		}
	}
}

// TestDefaultAvatarStable: the same id always maps to the same avatar, case
// does not matter, every result is in the catalog with no accessory and not
// chosen, and the mapping reaches every character and palette.
func TestDefaultAvatarStable(t *testing.T) {
	chars, pals := map[string]int{}, map[string]int{}
	for i := 0; i < 2400; i++ {
		id := uuid.NewString()
		a := DefaultAvatar(id, "")
		for j := 0; j < 3; j++ {
			if b := DefaultAvatar(id, ""); !reflect.DeepEqual(a, b) {
				t.Fatalf("%s: %+v then %+v", id, a, b)
			}
		}
		if up := DefaultAvatar(strings.ToUpper(id), ""); !reflect.DeepEqual(a, up) {
			t.Fatalf("%s: case changes the default: %+v vs %+v", id, a, up)
		}
		if avatarCat.characters[a.Character] == nil || !avatarCat.palettes[a.Palette] {
			t.Fatalf("%s: %+v is not in the catalog", id, a)
		}
		if a.Accessory != nil || a.Chosen || a.CatalogVersion != avatarCat.file.Version || a.Character == "" {
			t.Fatalf("%s: %+v", id, a)
		}
		chars[a.Character]++
		pals[a.Palette]++
	}
	if len(chars) != len(avatarCat.file.Characters) || len(pals) != len(avatarCat.file.Palettes) {
		t.Errorf("2400 ids reached %d characters and %d palettes", len(chars), len(pals))
	}
	// Fixed points, so a change to the rule can't pass by changing both sides.
	if got := fnv1a32(""); got != 0x811c9dc5 {
		t.Errorf("fnv1a32(\"\") = %#x", got)
	}
	if got := fnv1a32("a"); got != 0xe40c292c {
		t.Errorf("fnv1a32(\"a\") = %#x", got)
	}
}

// TestBuiltinAvatars: the Conductor is Orbit and M02's Studio agent is Quill
// (§3.1), from the catalog's builtins, whatever their ids; an unknown
// built-in key falls back to the id mapping.
func TestBuiltinAvatars(t *testing.T) {
	want := map[string]string{"conductor": "orbit", "studio": "quill"}
	for key, ch := range want {
		b, ok := avatarCat.file.Builtins[key]
		if !ok {
			t.Fatalf("catalog has no built-in %s", key)
		}
		if b.Character != ch {
			t.Errorf("catalog built-in %s is %s, want %s", key, b.Character, ch)
		}
		for i := 0; i < 20; i++ {
			a := DefaultAvatar(uuid.NewString(), key)
			if a.Character != ch || a.Palette != b.Palette || a.Accessory != nil || a.Chosen || a.CatalogVersion != avatarCat.file.Version {
				t.Fatalf("%s: %+v, want %s/%s", key, a, ch, b.Palette)
			}
		}
	}
	id := uuid.NewString()
	if got, plain := DefaultAvatar(id, "someone_else"), DefaultAvatar(id, ""); !reflect.DeepEqual(got, plain) {
		t.Errorf("unknown built-in: %+v, want the id mapping %+v", got, plain)
	}
	if ConductorKey != "conductor" {
		t.Errorf("ConductorKey = %q", ConductorKey)
	}
}

// TestDefaultAvatarVectors: every shared vector (web/src/avatars/vectors.json,
// also checked by web/src/avatars/default.test.ts) maps the same in Go.
func TestDefaultAvatarVectors(t *testing.T) {
	raw, err := os.ReadFile(repoFile("web", "src", "avatars", "vectors.json"))
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		CatalogVersion int `json:"catalog_version"`
		Vectors        []struct {
			ID         string  `json:"id"`
			BuiltinKey *string `json:"builtin_key"`
			FNV        *uint32 `json:"fnv1a32"`
			Character  string  `json:"character"`
			Palette    string  `json:"palette"`
		} `json:"vectors"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if f.CatalogVersion != avatarCat.file.Version {
		t.Errorf("vectors are for catalog %d, the copy is %d", f.CatalogVersion, avatarCat.file.Version)
	}
	if len(f.Vectors) < 10 {
		t.Fatalf("only %d vectors", len(f.Vectors))
	}
	builtins, hashed := 0, 0
	for _, v := range f.Vectors {
		key := ""
		if v.BuiltinKey != nil {
			key = *v.BuiltinKey
			builtins++
		}
		if v.FNV != nil {
			hashed++
			if got := fnv1a32(strings.ToLower(v.ID)); got != *v.FNV {
				t.Errorf("%s: fnv1a32 %d, want %d", v.ID, got, *v.FNV)
			}
		}
		a := DefaultAvatar(v.ID, key)
		if a.Character != v.Character || a.Palette != v.Palette || a.Accessory != nil || a.Chosen {
			t.Errorf("%s (builtin %q): %s/%s, want %s/%s", v.ID, key, a.Character, a.Palette, v.Character, v.Palette)
		}
	}
	if builtins == 0 || hashed == 0 {
		t.Errorf("vectors cover %d built-ins and %d hashed ids; want both", builtins, hashed)
	}
}
