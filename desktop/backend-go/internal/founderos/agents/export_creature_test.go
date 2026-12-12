package agents

// Test seams for creature_test.go (package agents_test): the pure rule over
// a stored row, without a database.

// CreatureRowForTest is a fos_agent_creatures row's rule inputs.
type CreatureRowForTest struct {
	Seed         int64
	Swatch       *int
	MigratedFrom *string
}

// CreatureForTest runs creatureFor.
func CreatureForTest(agentID, builtinKey string, slot int, colourToken string, row *CreatureRowForTest) Creature {
	var r *creatureRow
	if row != nil {
		r = &creatureRow{seed: row.Seed, swatch: row.Swatch, migratedFrom: row.MigratedFrom}
	}
	return creatureFor(agentID, builtinKey, slot, colourToken, r)
}
