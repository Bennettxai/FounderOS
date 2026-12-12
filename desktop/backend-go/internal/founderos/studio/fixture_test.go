package studio_test

import (
	"fmt"
	"testing"

	"github.com/google/uuid"
)

// fixture is the M02-T01 fixture library: about 40 edits across all five
// stages, versions with notes at times, an open run with a question, a
// failed run, rules at every scope, about 200 shots and 30 photos over 3
// shoots, and one level-1-only source. Tests only; never part of the seed.
type fixture struct {
	shoots     []uuid.UUID
	austin     uuid.UUID
	edits      map[string][]uuid.UUID // by stored stage
	inProgress uuid.UUID              // a review edit with an open revise job
	question   uuid.UUID              // the run with a question
	failed     uuid.UUID              // the failed job
	level1     uuid.UUID              // a Drive source with nothing tagged
	style      uuid.UUID
	shots      int
	photos     int
}

func (e *env) fixture() fixture {
	e.t.Helper()
	f := fixture{edits: map[string][]uuid.UUID{}}
	src := e.source()
	for i, title := range []string{"Austin Nov 19", "Bali retreat", "Studio talking head"} {
		sh := e.id(`INSERT INTO fos_studio_shoots (workspace_id, title, shot_on, source_id) VALUES ($1, $2, $3::date, $4) RETURNING id`, e.ws, title, fmt.Sprintf("2026-11-%02d", 17+i), src)
		f.shoots = append(f.shoots, sh)
		for c := 0; c < 10; c++ {
			clip := e.id(`INSERT INTO fos_studio_clips (workspace_id, source_id, shoot_id, origin, storage_key, filename, index_state, fps)
				VALUES ($1, $2, $3, 'upload', $1::uuid::text || '/studio/clip-' || gen_random_uuid() || '/C.MP4', 'C' || $4::int::text || '.MP4', 'tagged', 30) RETURNING id`, e.ws, src, sh, i*100+c)
			for s := 0; s < 7; s++ {
				tod := []string{"night", "morning", "golden hour", "midday"}[(c+s)%4]
				shotType := []string{"wide", "close-up", "drone", "selfie"}[(s)%4]
				caption := fmt.Sprintf("%s shot %d in %s", shotType, s, title)
				e.exec(`INSERT INTO fos_studio_shots (workspace_id, clip_id, t_in_ms, t_out_ms, caption, time_of_day, setting, shot_type, activity, search_text, tagged_at, thumb_key)
					VALUES ($1, $2, $3, $3 + 4000, $4, $5, 'outdoor', ARRAY[$6], '{walking}', $4 || ' ' || $5, now(), $1::uuid::text || '/studio/shot-x/t.jpg')`, e.ws, clip, s*4000, caption, tod, shotType)
				f.shots++
			}
		}
		for p := 0; p < 10; p++ {
			c := e.id(`INSERT INTO fos_studio_clips (workspace_id, source_id, shoot_id, origin, storage_key, filename, media, index_state) VALUES ($1, $2, $3, 'upload', 'k', 'IMG.jpg', 'photo', 'tagged') RETURNING id`, e.ws, src, sh)
			e.exec(`INSERT INTO fos_studio_photos (workspace_id, clip_id, caption, setting, search_text) VALUES ($1, $2, 'Photo in ' || $3, 'outdoor', 'photo ' || $3)`, e.ws, c, title)
			f.photos++
		}
	}
	f.austin = f.shoots[0]
	f.level1 = e.id(`INSERT INTO fos_studio_sources (workspace_id, kind, name, drive_folder_id) VALUES ($1, 'drive_folder', 'Phone archive', 'level1folder') RETURNING id`, e.ws)
	e.exec(`INSERT INTO fos_studio_clips (workspace_id, source_id, origin, drive_file_id, filename) VALUES ($1, $2, 'drive', 'lvl1file', 'IMG_9.MOV')`, e.ws, f.level1)
	stages := []struct {
		stage string
		n     int
	}{{"in_edit", 8}, {"review", 12}, {"approved", 10}, {"posted", 10}}
	for _, st := range stages {
		for i := 0; i < st.n; i++ {
			name := fmt.Sprintf("%s reel %d", map[string]string{"in_edit": "Bali", "review": "Austin", "approved": "Studio", "posted": "Launch"}[st.stage], i+1)
			versions := 2
			if st.stage == "in_edit" {
				versions = 0
			}
			ed := e.edit(name, st.stage, versions)
			e.exec(`INSERT INTO fos_studio_edit_shoots (workspace_id, edit_id, shoot_id) VALUES ($1, $2, $3)`, e.ws, ed, f.shoots[i%3])
			if versions > 0 {
				e.note(ed, 2, ms(14000), "Cut the pause at the hook", map[bool]string{true: "open", false: "resolved"}[st.stage == "review"])
				e.note(ed, 2, nil, "Music louder overall", "resolved")
			}
			if st.stage == "approved" || st.stage == "posted" {
				e.exec(`UPDATE fos_studio_edits SET approved_version = 2, name_state = 'final' WHERE id = $1`, ed)
			}
			if st.stage == "posted" {
				e.exec(`INSERT INTO fos_studio_posts (workspace_id, edit_id, platform, posted_on, source, url) VALUES ($1, $2, 'instagram', '2026-11-10', 'hand', 'https://instagram.com/p/x')`, e.ws, ed)
			}
			f.edits[st.stage] = append(f.edits[st.stage], ed)
		}
	}
	f.inProgress = f.edits["review"][11]
	e.exec(`INSERT INTO fos_studio_jobs (workspace_id, kind, edit_id, status) VALUES ($1, 'revise', $2, 'queued')`, e.ws, f.inProgress)
	qj := e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, edit_id, status, claimed_at) VALUES ($1, 'start_edit', $2, 'running', now()) RETURNING id`, e.ws, f.edits["in_edit"][0])
	f.question = e.id(`INSERT INTO fos_studio_runs (workspace_id, job_id, edit_id, kind, label, phase, question) VALUES ($1, $2, $3, 'start_edit', 'Bali reel 1', 'Plan cut', 'Use the drone shot as the hook?') RETURNING id`, e.ws, qj, f.edits["in_edit"][0])
	f.failed = e.id(`INSERT INTO fos_studio_jobs (workspace_id, kind, edit_id, status, reason, finished_at) VALUES ($1, 'rerender', $2, 'failed', 'ffmpeg exited 1', now()) RETURNING id`, e.ws, f.edits["in_edit"][1])
	e.exec(`INSERT INTO fos_studio_runs (workspace_id, job_id, kind, label, phase, outcome, error, finished_at) VALUES ($1, $2, 'rerender', 'Bali reel 2', 'Render', 'failed', 'ffmpeg exited 1', now())`, e.ws, f.failed)
	f.style = e.id(`INSERT INTO fos_studio_styles (workspace_id, slug, name, format, aspect, status, skills) VALUES ($1, 'bold', 'Bold captions', 'short-form', '9:16', 'ready', '[{"slug": "captions", "version": "000000000001"}]') RETURNING id`, e.ws)
	e.exec(`INSERT INTO fos_studio_rules (workspace_id, scope, body, source) VALUES ($1, 'universal', 'No stock music', 'manual')`, e.ws)
	e.exec(`INSERT INTO fos_studio_rules (workspace_id, scope, style_id, body, source) VALUES ($1, 'style', $2, 'Captions in the lower third', 'manual')`, e.ws, f.style)
	e.exec(`INSERT INTO fos_studio_rules (workspace_id, scope, edit_id, body, source) VALUES ($1, 'edit', $2, 'Keep the drone shot', 'chat')`, e.ws, f.edits["review"][0])
	e.exec(`INSERT INTO fos_studio_rules (workspace_id, scope, skill_slug, body, source, hard) VALUES ($1, 'skill', 'captions', 'Never over the face', 'manual', true)`, e.ws)
	return f
}

// M02-T01: exact counts per stage, one open question, one failed run, one
// level-1 source.
func TestFixtureCounts(t *testing.T) {
	e := newEnv(t)
	f := e.fixture()
	r := e.call("GET", "/edits/search?limit=50&stage=review", e.owner, nil)
	if n := len(r.body["items"].([]any)); n != 11 {
		t.Fatalf("review %d (12 stored, one reads in progress)", n)
	}
	for stage, want := range map[string]int{"in_progress": 9, "finished": 10, "posted": 10} {
		r := e.call("GET", "/edits/search?limit=50&stage="+stage, e.owner, nil)
		if n := len(r.body["items"].([]any)); n != want {
			t.Errorf("%s: %d, want %d", stage, n, want)
		}
	}
	r = e.call("GET", "/edits/search?limit=50&stage=raw", e.owner, nil)
	if n := len(r.body["items"].([]any)); n != 0 {
		t.Errorf("raw %d (every fixture shoot has edits)", n)
	}
	if f.shots != 210 || f.photos != 30 {
		t.Fatalf("shots %d photos %d", f.shots, f.photos)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_runs WHERE question IS NOT NULL AND answer IS NULL AND outcome IS NULL AND workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("open questions %s", n)
	}
	if n := e.scalar(`SELECT count(*)::text FROM fos_studio_runs WHERE outcome = 'failed' AND workspace_id = $1`, e.ws); n != "1" {
		t.Fatalf("failed runs %s", n)
	}
	st := e.call("GET", "/status", e.owner, nil)
	levels := map[string]string{}
	for _, x := range st.body["footage"].(map[string]any)["by_source"].([]any) {
		levels[x.(map[string]any)["name"].(string)] = x.(map[string]any)["level"].(string)
	}
	if levels["Phone archive"] != "files" || levels["Uploads"] != "index" {
		t.Fatalf("levels %v", levels)
	}
	if n := e.scalar(`SELECT count(DISTINCT scope)::text FROM fos_studio_rules WHERE workspace_id = $1`, e.ws); n != "4" {
		t.Fatalf("rule scopes %s", n)
	}
}
