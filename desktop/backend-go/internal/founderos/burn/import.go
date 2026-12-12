package burn

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/burn/parse"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
)

// ImportGladOS is the importer's "usage" plug-in (W04-11, W09-63):
// fos-import-glados --only usage reads GladOS's usage_daily (each machine's
// day totals) and usage_readings (pushed per-model rows) from the guarded,
// read-only snapshot into fos_burn_daily as source "import". Day totals have
// no lane (lane unknown, parts null). Ollama rows are dropped and counted.
// It folds with the same GREATEST upsert as the reader, so running it twice
// changes nothing, and a day the local reader also saw keeps the larger
// reading (dedupe). Without --apply it only reports.
func ImportGladOS(in importglados.PluginInput) error {
	ctx := in.Ctx
	rep := in.Report
	if rep.Skipped == nil {
		rep.Skipped = map[string]int{}
	}
	byMachine := map[string][]DayRow{}
	readDaily, err := hasTable(ctx, in.Source, "usage_daily", "machine", "plan", "day", "burn")
	if err != nil {
		return err
	}
	if readDaily {
		rows, err := in.Source.Query(ctx, `SELECT machine, plan, day, burn FROM usage_daily ORDER BY machine, plan, day`)
		if err != nil {
			return err
		}
		for _, r := range rows {
			m, plan, day := str(r["machine"]), strings.ToLower(str(r["plan"])), str(r["day"])
			if plan == "ollama" {
				rep.Skipped["ollama"]++
				continue
			}
			b, ok := num(r["burn"])
			if !ok || m == "" {
				rep.Skipped["invalid"]++
				continue
			}
			byMachine[m] = append(byMachine[m], DayRow{Plan: plan, Day: day, Model: "", Lane: parse.LaneUnknown, Burn: b})
		}
	} else {
		rep.Notes = append(rep.Notes, "The snapshot has no usage_daily table.")
	}
	readReadings, err := hasTable(ctx, in.Source, "usage_readings", "machine", "plan", "day", "model", "input", "output", "cache_write")
	if err != nil {
		return err
	}
	if readReadings {
		rows, err := in.Source.Query(ctx, `SELECT machine, plan, day, model, input, output, cache_write FROM usage_readings ORDER BY machine, plan, day, model`)
		if err != nil {
			return err
		}
		for _, r := range rows {
			m, plan, day := str(r["machine"]), strings.ToLower(str(r["plan"])), str(r["day"])
			if plan == "ollama" {
				rep.Skipped["ollama"]++
				continue
			}
			inp, ok1 := num(r["input"])
			out, ok2 := num(r["output"])
			cw, ok3 := num(r["cache_write"])
			if !ok1 || !ok2 || !ok3 || m == "" {
				rep.Skipped["invalid"]++
				continue
			}
			byMachine[m] = append(byMachine[m], DayRow{Plan: plan, Day: day, Model: str(r["model"]), Lane: parse.LaneUnknown, Input: &inp, Output: &out, CacheWrite: &cw})
		}
	}
	names := make([]string, 0, len(byMachine))
	for m := range byMachine {
		names = append(names, m)
	}
	sort.Strings(names)
	now := time.Now().UTC()
	return in.Tx(func(ctx context.Context, tx pgx.Tx) error {
		st := &Store{}
		for _, name := range names {
			rows := byMachine[name]
			clean := rows[:0]
			for _, r := range rows {
				r := r
				if !cleanRow(&r) {
					rep.Skipped["invalid"]++
					continue
				}
				clean = append(clean, r)
			}
			n, same, err := countNew(ctx, tx, clip(name, 120), clean)
			if err != nil {
				return err
			}
			rep.New += n
			rep.Same += same
			if !in.Apply {
				continue
			}
			ref, err := st.machine(ctx, tx, MachineKey{Source: SourceImport, Name: clip(name, 120)}, &SourceFlags{Claude: hasPlan(clean, PlanClaude), Codex: hasPlan(clean, PlanCodex)}, now, nil)
			if err != nil {
				return err
			}
			var stored, skipped int
			if err := st.foldRows(ctx, tx, ref, clean, now, &stored, &skipped); err != nil {
				return err
			}
		}
		rep.Notes = append(rep.Notes, fmt.Sprintf("%d machines' usage history.", len(names)))
		return nil
	})
}

func hasPlan(rows []DayRow, plan string) bool {
	for _, r := range rows {
		if r.Plan == plan {
			return true
		}
	}
	return false
}

// countNew counts rows the import would add, and rows already held at the
// same or a higher value.
func countNew(ctx context.Context, tx pgx.Tx, name string, rows []DayRow) (n, same int, err error) {
	type key struct{ plan, day, model string }
	have := map[key]int64{}
	q, err := tx.Query(ctx, `SELECT d.plan, d.day::text, d.model, d.burn FROM fos_burn_daily d
		JOIN fos_burn_machines m ON m.id = d.machine_ref WHERE m.source = 'import' AND m.name = $1`, name)
	if err != nil {
		return 0, 0, err
	}
	for q.Next() {
		var k key
		var b int64
		if err := q.Scan(&k.plan, &k.day, &k.model, &b); err != nil {
			q.Close()
			return 0, 0, err
		}
		have[k] = b
	}
	q.Close()
	if err := q.Err(); err != nil {
		return 0, 0, err
	}
	for _, r := range rows {
		if b, ok := have[key{r.Plan, r.Day, r.Model}]; ok && b >= r.Burn {
			same++
		} else {
			n++
		}
	}
	return n, same, nil
}

func hasTable(ctx context.Context, src *importglados.Source, table string, cols ...string) (bool, error) {
	have, err := src.Columns(ctx, table)
	if err != nil {
		return false, err
	}
	if len(have) == 0 {
		return false, nil
	}
	for _, c := range cols {
		if !have[c] {
			return false, nil
		}
	}
	return true, nil
}

func str(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return strings.TrimSpace(x)
	}
	return strings.TrimSpace(fmt.Sprint(v))
}

func num(v any) (int64, bool) {
	switch x := v.(type) {
	case int64:
		return x, x >= 0
	case int:
		return int64(x), x >= 0
	case float64:
		return int64(x), x >= 0
	case string:
		n, err := strconv.ParseInt(strings.TrimSpace(x), 10, 64)
		return n, err == nil && n >= 0
	}
	return 0, false
}
