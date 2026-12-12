package agents

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"hash/fnv"
	"regexp"
	"strings"

	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// W05 agent avatars (spec/v2/workstreams/W05-agents.md §3.1, §5, §6): the
// catalog the server validates against, and the default mapping every agent
// nobody has chosen for is drawn with. The same mapping runs in the web
// (web/src/avatars/default.ts); both check the shared vectors in
// web/src/avatars/vectors.json.

// AgentAvatar is how an agent is drawn. It is always present on Agent and
// AgentSummary: Chosen is false for the default.
type AgentAvatar struct {
	Character      string  `json:"character"`
	Palette        string  `json:"palette"`
	Accessory      *string `json:"accessory"`
	Chosen         bool    `json:"chosen"`
	CatalogVersion int     `json:"catalog_version"`
}

// AvatarInput is PUT /agents/:id/avatar.
type AvatarInput struct {
	Character string  `json:"character"`
	Palette   string  `json:"palette"`
	Accessory *string `json:"accessory"`
}

// AvatarCatalog is GET /agents/avatars/catalog.
type AvatarCatalog struct {
	Version    int                      `json:"version"`
	Characters []AvatarCatalogCharacter `json:"characters"`
	Palettes   []string                 `json:"palettes"`
}

// AvatarCatalogCharacter is one character and the accessories that fit it.
type AvatarCatalogCharacter struct {
	Key         string   `json:"key"`
	Name        string   `json:"name"`
	Accessories []string `json:"accessories"`
}

// avatarCatalogJSON is the Go copy of web/src/avatars/catalog.json, written
// by scripts/fos/avatars/sync-catalog.mjs (TestAvatarCatalogInSync fails on
// drift).
//
//go:embed avatar_catalog.json
var avatarCatalogJSON []byte

// avatarCatalogFile is the catalog file's shape.
type avatarCatalogFile struct {
	Version  int `json:"version"`
	Palettes []struct {
		Key   string `json:"key"`
		Name  string `json:"name"`
		Token string `json:"token"`
	} `json:"palettes"`
	Accessories []struct {
		Key  string `json:"key"`
		Name string `json:"name"`
	} `json:"accessories"`
	Characters []struct {
		Key         string   `json:"key"`
		Name        string   `json:"name"`
		Silhouette  string   `json:"silhouette"`
		Accessories []string `json:"accessories"`
	} `json:"characters"`
	Builtins map[string]struct {
		Character string `json:"character"`
		Palette   string `json:"palette"`
	} `json:"builtins"`
}

// avatarCatalog is the parsed catalog with lookups.
type avatarCatalog struct {
	file       avatarCatalogFile
	view       AvatarCatalog
	characters map[string]map[string]bool // character -> accessories that fit
	palettes   map[string]bool
}

var (
	avatarKeyPattern     = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}$`)
	avatarPalettePattern = regexp.MustCompile(`^cat-[0-9]{1,2}$`)
	avatarCat            = mustAvatarCatalog(avatarCatalogJSON)
)

// parseAvatarCatalog parses and checks a catalog: unique keys that fit the
// migration's patterns, accessories the catalog defines, built-ins that name
// a known character and palette.
func parseAvatarCatalog(raw []byte) (*avatarCatalog, error) {
	var f avatarCatalogFile
	if err := json.Unmarshal(raw, &f); err != nil {
		return nil, fmt.Errorf("avatar catalog: %w", err)
	}
	if f.Version < 1 || len(f.Characters) == 0 || len(f.Palettes) == 0 {
		return nil, fmt.Errorf("avatar catalog: needs a version, characters and palettes")
	}
	c := &avatarCatalog{file: f, characters: map[string]map[string]bool{}, palettes: map[string]bool{}}
	c.view = AvatarCatalog{Version: f.Version, Characters: []AvatarCatalogCharacter{}, Palettes: []string{}}
	known := map[string]bool{}
	for _, a := range f.Accessories {
		if !avatarKeyPattern.MatchString(a.Key) || known[a.Key] {
			return nil, fmt.Errorf("avatar catalog: bad or repeated accessory %q", a.Key)
		}
		known[a.Key] = true
	}
	for _, p := range f.Palettes {
		if !avatarPalettePattern.MatchString(p.Key) || c.palettes[p.Key] {
			return nil, fmt.Errorf("avatar catalog: bad or repeated palette %q", p.Key)
		}
		c.palettes[p.Key] = true
		c.view.Palettes = append(c.view.Palettes, p.Key)
	}
	for _, ch := range f.Characters {
		if !avatarKeyPattern.MatchString(ch.Key) || c.characters[ch.Key] != nil || ch.Name == "" {
			return nil, fmt.Errorf("avatar catalog: bad or repeated character %q", ch.Key)
		}
		fits := map[string]bool{}
		acc := []string{}
		for _, a := range ch.Accessories {
			if !known[a] {
				return nil, fmt.Errorf("avatar catalog: character %s lists unknown accessory %q", ch.Key, a)
			}
			fits[a] = true
			acc = append(acc, a)
		}
		c.characters[ch.Key] = fits
		c.view.Characters = append(c.view.Characters, AvatarCatalogCharacter{Key: ch.Key, Name: ch.Name, Accessories: acc})
	}
	for key, b := range f.Builtins {
		if c.characters[b.Character] == nil || !c.palettes[b.Palette] {
			return nil, fmt.Errorf("avatar catalog: built-in %s names an unknown character or palette", key)
		}
	}
	return c, nil
}

func mustAvatarCatalog(raw []byte) *avatarCatalog {
	c, err := parseAvatarCatalog(raw)
	if err != nil {
		panic("founderos: " + err.Error())
	}
	return c
}

// Catalog is the GET /agents/avatars/catalog body (a copy; callers may keep it).
func (c *avatarCatalog) Catalog() AvatarCatalog {
	out := AvatarCatalog{Version: c.view.Version, Palettes: append([]string{}, c.view.Palettes...)}
	out.Characters = make([]AvatarCatalogCharacter, len(c.view.Characters))
	for i, ch := range c.view.Characters {
		out.Characters[i] = AvatarCatalogCharacter{Key: ch.Key, Name: ch.Name, Accessories: append([]string{}, ch.Accessories...)}
	}
	return out
}

// fnv1a32 is FNV-1a, 32 bit, over the UTF-8 bytes of s.
func fnv1a32(s string) uint32 {
	h := fnv.New32a()
	_, _ = h.Write([]byte(s))
	return h.Sum32()
}

// DefaultAvatar is how an agent nobody has chosen for is drawn: a built-in's
// fixed default from the catalog, else the stable mapping from its id
// (h = fnv1a32(lowercase(id)); character = characters[h mod n];
// palette = palettes[(h / n) mod m]; no accessory). builtinKey is "" for an
// ordinary agent.
func DefaultAvatar(agentID, builtinKey string) AgentAvatar {
	return avatarCat.defaultFor(agentID, builtinKey)
}

func (c *avatarCatalog) defaultFor(agentID, builtinKey string) AgentAvatar {
	if b, ok := c.file.Builtins[builtinKey]; ok && builtinKey != "" {
		return AgentAvatar{Character: b.Character, Palette: b.Palette, CatalogVersion: c.file.Version}
	}
	h := fnv1a32(strings.ToLower(agentID))
	n, m := uint32(len(c.file.Characters)), uint32(len(c.file.Palettes))
	return AgentAvatar{
		Character:      c.file.Characters[h%n].Key,
		Palette:        c.file.Palettes[(h/n)%m].Key,
		CatalogVersion: c.file.Version,
	}
}

// check validates a choice against the catalog: 400 unknown_character,
// unknown_palette or accessory_not_for_character. It returns the choice with
// an empty accessory normalised to none.
func (c *avatarCatalog) check(in AvatarInput) (AvatarInput, error) {
	fits, ok := c.characters[in.Character]
	if !ok {
		return in, platform.BadRequest("unknown_character", "Pick one of the catalog's characters.")
	}
	if !c.palettes[in.Palette] {
		return in, platform.BadRequest("unknown_palette", "Pick one of the catalog's palettes.")
	}
	if in.Accessory != nil && *in.Accessory == "" {
		in.Accessory = nil
	}
	if in.Accessory != nil && !fits[*in.Accessory] {
		return in, platform.BadRequest("accessory_not_for_character", fmt.Sprintf("That accessory doesn't fit %s.", in.Character))
	}
	return in, nil
}
