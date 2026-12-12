package agents

import (
	"regexp"
	"strconv"
	"strings"
)

// 2.2 B creatures (spec/v3/workstreams/B-brain.md §6.7, §12, §13, B-52;
// SPEC CR44: creatures are B's end to end). An agent's creature is a seed,
// an optional swatch and a hue family; the web draws it. The default rule
// below runs in the web too (web/src/creatures/defaults.ts), and both check
// the shared vectors in web/src/creatures/vectors.json:
//
//	seed       = fnv1a32(utf8(lowercase(agent_id)))
//	swatch     = the stored choice (0..5), else null
//	hue_family = "conductor" for the Conductor; "builtin" for any other
//	             built-in or an agent with no department; "dept-N" for a
//	             department whose colour_token is "chart-N" (N 1..8); else
//	             "dept-" + (slot mod 8 + 1), slot = the department's index in
//	             the workspace ordered by (position, id)
//	source     = "chosen", "migrated" (from a 2.1 avatar), else "default"
//
// The body never depends on state (D44, CR46), so nothing here knows one.

// Creature is GET and PUT /agents/{id}/creature (instrument.yaml).
type Creature struct {
	Seed      uint32 `json:"seed"`
	Swatch    *int   `json:"swatch"`
	HueFamily string `json:"hue_family"`
	Source    string `json:"source"`
}

// CreatureInput is the PUT body: a swatch 0..5, or null to go back to the default.
type CreatureInput struct {
	Swatch *int `json:"swatch"`
}

// CreatureChangedType is the activity type (and agents-topic event) a swatch
// pick or a reset writes, so open screens redraw the creature.
const CreatureChangedType = "agents.creature_changed"

// SwatchCount is how many swatches a family offers (B-53).
const SwatchCount = 6

// Creature sources.
const (
	CreatureDefault  = "default"
	CreatureChosen   = "chosen"
	CreatureMigrated = "migrated"
)

// CreatureSeed is the default seed for an agent id.
func CreatureSeed(agentID string) uint32 { return fnv1a32(strings.ToLower(agentID)) }

var chartToken = regexp.MustCompile(`^chart-([1-8])$`)

// CreatureFamily names an agent's hue family. slot is the department's dial
// slot (its index by position, then id), or -1 when the agent has none.
func CreatureFamily(builtinKey string, slot int, colourToken string) string {
	switch {
	case builtinKey == ConductorKey:
		return "conductor"
	case builtinKey != "":
		return "builtin"
	}
	if m := chartToken.FindStringSubmatch(strings.TrimSpace(colourToken)); m != nil {
		return "dept-" + m[1]
	}
	if slot < 0 {
		return "builtin"
	}
	return "dept-" + strconv.Itoa(slot%8+1)
}

var paletteNumber = regexp.MustCompile(`[0-9]+`)

// SwatchFromPalette is migration 330's carry-over: a 2.1 palette ("cat-7")
// to a swatch (its number mod 6), or nil when it has no number.
func SwatchFromPalette(palette string) *int {
	m := paletteNumber.FindString(palette)
	if m == "" {
		return nil
	}
	n, err := strconv.Atoi(m)
	if err != nil {
		return nil
	}
	n %= SwatchCount
	return &n
}

// creatureRow is one fos_agent_creatures row.
type creatureRow struct {
	seed         int64
	swatch       *int
	migratedFrom *string
}

// creatureFor is the creature an agent draws with: its row, else the default.
// A carried-over row whose seed the backfill hasn't set yet (0) uses the
// default seed, so a read before the first boot's backfill is still right.
func creatureFor(agentID, builtinKey string, slot int, colourToken string, row *creatureRow) Creature {
	c := Creature{Seed: CreatureSeed(agentID), HueFamily: CreatureFamily(builtinKey, slot, colourToken), Source: CreatureDefault}
	if row == nil {
		return c
	}
	migrated := row.migratedFrom != nil && strings.HasPrefix(*row.migratedFrom, "avatar:")
	if row.seed > 0 || !migrated {
		c.Seed = uint32(row.seed)
	}
	if c.HueFamily != "conductor" && row.swatch != nil && *row.swatch >= 0 && *row.swatch < SwatchCount {
		s := *row.swatch
		c.Swatch = &s
	}
	if migrated {
		c.Source = CreatureMigrated
	} else {
		c.Source = CreatureChosen
	}
	return c
}
