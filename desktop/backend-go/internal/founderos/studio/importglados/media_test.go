package importglados_test

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/studio/importglados"
)

func (e *env) files(rep *importglados.Report, entity string) []importglados.File {
	if ent := rep.Entities[entity]; ent != nil {
		return ent.Files
	}
	return nil
}

func hasFile(fs []importglados.File, row, field, code string) *importglados.File {
	for i, f := range fs {
		if f.Row == row && f.Field == field && f.Code == code {
			return &fs[i]
		}
	}
	return nil
}

// TestMediaCopyAndLink (W09-44): the Library is copied into FounderOS storage
// (each write a storage usage row), re-runs copy only what's new or changed,
// and Finals are never copied: they get Drive keys from the xattr and play
// once Google is connected (Not configured until then).
func TestMediaCopyAndLink(t *testing.T) {
	e := newEnv(t)
	st := storage.From(e.d)
	rep := e.run(true, func(o *importglados.Options) { o.With = []string{"edits"} })
	ctx := context.Background()
	sid := id(e.ws, "styles", "talking-head-reel")
	for _, k := range []string{
		e.ws.String() + "/studio/style-" + sid + "/poster.jpg",
		e.ws.String() + "/studio/style-" + sid + "/loop.mp4",
		e.ws.String() + "/studio/style-" + sid + "/v2-picker.mp4",
		e.ws.String() + "/studio/asset-" + id(e.ws, "assets", "a1") + "/night-drive.m4a",
		e.ws.String() + "/studio/asset-" + id(e.ws, "assets", "a1") + "/preview.png",
	} {
		o, err := st.Stat(ctx, k)
		if err != nil || o.Size == 0 {
			t.Fatalf("%s not copied: %v", k, err)
		}
	}
	if got := e.scalar(`SELECT poster_key FROM fos_studio_styles WHERE id = $1`, sid); got != e.ws.String()+"/studio/style-"+sid+"/poster.jpg" {
		t.Fatalf("poster key %s", got)
	}
	if rep.Media.Copied != 21 || rep.Media.BytesCopied == 0 || rep.Media.FilesToLink != 2 || rep.Media.DriveIDsFound != 2 || rep.Media.DriveIDsNone != 1 {
		t.Fatalf("media %+v", rep.Media)
	}
	usage := e.scalar(`SELECT count(*)::text || ':' || sum(quantity)::bigint::text || ':' || max(unit) || ':' || coalesce(max(cost_cents)::text, 'null') FROM fos_usage_events WHERE workspace_id = $1 AND kind = 'storage'`, e.ws)
	if usage != "21:"+itoa64(rep.Media.BytesCopied)+":bytes:null" {
		t.Fatalf("storage usage %s", usage)
	}
	// The Final is linked: a Drive key, nothing copied, and it doesn't play until Google is connected.
	key := e.scalar(`SELECT video_key FROM fos_studio_versions WHERE edit_id = $1`, id(e.ws, "edits", "e-reel"))
	if p, err := storage.ParseKey(key); err != nil || p.Module != "drive" || p.ID != "1ReelFinalDriveId0000000000000001" {
		t.Fatalf("final key %s %v", key, err)
	}
	if _, _, err := st.Get(ctx, key, nil); err == nil || !strings.Contains(strings.ToLower(err.Error()), "not configured") {
		t.Fatalf("a linked Final played without Google: %v", err)
	}
	// A changed file is copied again; the rest isn't.
	p := filepath.Join(e.lib, "08 Assets", "Music", "night-drive.m4a")
	if err := os.WriteFile(p, []byte("music bytes, remastered"), 0o644); err != nil {
		t.Fatal(err)
	}
	rep = e.run(true, func(o *importglados.Options) { o.With = []string{"edits"} })
	if rep.Media.Copied != 1 || rep.Entities["assets"].Update != 1 {
		t.Fatalf("after a change: %+v %+v", rep.Media, rep.Entities["assets"])
	}
	if o, _ := st.Stat(ctx, e.ws.String()+"/studio/asset-"+id(e.ws, "assets", "a1")+"/night-drive.m4a"); o.Size != int64(len("music bytes, remastered")) {
		t.Fatalf("size %d", o.Size)
	}

	// --media link: everything links; a file without a Drive id is reported.
	e2 := newEnv(t)
	rep = e2.run(true, func(o *importglados.Options) { o.Media = "link" })
	if rep.Media.Copied != 0 || storageFiles(t, e2.d.Config.StorageDir) != 0 {
		t.Fatalf("link mode copied %+v", rep.Media)
	}
	if f := hasFile(e2.files(rep, "assets"), "a4", "drive_path", "missing_file"); f == nil {
		t.Fatal("a4")
	}
	if f := hasFile(e2.files(rep, "assets"), "a1", "drive_path", "missing_file"); f == nil || f.Reason != "no_drive_id" {
		t.Fatalf("a1 without a Drive id: %+v", e2.files(rep, "assets"))
	}
}

func itoa64(n int64) string { return strconv.FormatInt(n, 10) }

// TestMissingFiles (W09-45): each case of §7.4, never faked.
func TestMissingFiles(t *testing.T) {
	e := newEnv(t)
	rep := e.run(true, func(o *importglados.Options) { o.With = []string{"edits"} })
	cases := []struct {
		name, entity, row, field, code string
		check                          func(t *testing.T, f *importglados.File)
	}{
		{"required missing skips the row with every path tried", "assets", "a4", "drive_path", "missing_file", func(t *testing.T, f *importglados.File) {
			if len(f.Tried) != 1 || f.Tried[0] != "08 Assets/SFX/lost.wav" || e.scalar(`SELECT count(*)::text FROM fos_studio_assets WHERE id = $1`, id(e.ws, "assets", "a4")) != "0" {
				t.Fatalf("%+v", f)
			}
		}},
		{"required missing: a demo version", "demo_versions", "demo-thp@v1", "video_path", "missing_file", func(t *testing.T, f *importglados.File) {
			if len(f.Tried) != 2 || e.scalar(`SELECT count(*)::text FROM fos_studio_versions WHERE edit_id = $1`, id(e.ws, "edits", "demo-thp")) != "0" {
				t.Fatalf("%+v", f)
			}
		}},
		{"optional missing imports the row with a null key", "assets", "a6", "preview", "missing_optional", func(t *testing.T, f *importglados.File) {
			if e.scalar(`SELECT coalesce(preview_key, 'null') FROM fos_studio_assets WHERE id = $1`, id(e.ws, "assets", "a6")) != "null" {
				t.Fatal("a6 preview")
			}
		}},
		{"a style whose media is all missing imports without media", "styles", "talking-head-punchy", "thumb_path", "missing_optional", func(t *testing.T, f *importglados.File) {
			got := e.scalar(`SELECT status || '|' || coalesce(poster_key, 'null') || '|' || coalesce(loop_key, 'null') || '|' || coalesce(picker_key, 'null') || '|' || family || variant FROM fos_studio_styles WHERE id = $1`, id(e.ws, "styles", "talking-head-punchy"))
			if got != "review|null|null|null|talking-headB" {
				t.Fatalf("style %s", got)
			}
		}},
		{"07 Assets falls back to 08 Assets", "assets", "a2", "drive_path", "remapped", func(t *testing.T, f *importglados.File) {
			if f.Path != "08 Assets/SFX/whoosh.wav" || !strings.HasSuffix(e.scalar(`SELECT storage_key FROM fos_studio_assets WHERE id = $1`, id(e.ws, "assets", "a2")), "/whoosh.wav") {
				t.Fatalf("%+v", f)
			}
		}},
		{"a null path found by the Styles/<slug>/v<N>/ convention", "demo_versions", "demo-th@v1", "video_path", "found_by_convention", func(t *testing.T, f *importglados.File) {
			if f.Path != "01 Brands/Brody Automates/Styles/talking-head-reel/v1/demo.mp4" ||
				e.scalar(`SELECT count(*)::text FROM fos_studio_versions WHERE edit_id = $1 AND number = 1`, id(e.ws, "edits", "demo-th")) != "1" {
				t.Fatalf("%+v", f)
			}
		}},
		{"a Final without a Drive id skips its version", "versions", "e-old@v1", "video_path", "missing_file", func(t *testing.T, f *importglados.File) {
			if f.Reason != "no_drive_id" {
				t.Fatalf("%+v", f)
			}
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			f := hasFile(e.files(rep, c.entity), c.row, c.field, c.code)
			if f == nil {
				t.Fatalf("no %s for %s %s.%s in %+v", c.code, c.entity, c.row, c.field, e.files(rep, c.entity))
			}
			c.check(t, f)
		})
	}
	t.Run("--media none writes no placeholder key", func(t *testing.T) {
		n := newEnv(t)
		rep := n.run(true, func(o *importglados.Options) { o.Media = "none" })
		if rep.Entities["assets"].Skipped["skipped_no_media"] != 6 || n.count("fos_studio_assets") != 0 {
			t.Fatalf("assets %+v", rep.Entities["assets"])
		}
		if hasFile(n.files(rep, "styles"), "talking-head-reel", "thumb_path", "skipped_no_media") == nil {
			t.Fatal("no skipped_no_media on the style")
		}
		if got := n.scalar(`SELECT count(*)::text FROM fos_studio_styles WHERE workspace_id = $1 AND (poster_key IS NOT NULL OR loop_key IS NOT NULL OR picker_key IS NOT NULL)`, n.ws); got != "0" {
			t.Fatal("a placeholder key was written")
		}
		if storageFiles(t, n.d.Config.StorageDir) != 0 {
			t.Fatal("--media none stored files")
		}
		// Without --library there's no media either.
		o := n.opts(false)
		o.Library, o.Media = "", "none"
		if _, err := importglados.Run(context.Background(), n.d, o); err != nil {
			t.Fatal(err)
		}
	})
}
