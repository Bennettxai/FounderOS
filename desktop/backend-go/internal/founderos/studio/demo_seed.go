package studio

// The demo workspace's Studio (W12 §3.7, §3.9, D23). Everything is written
// into Studio's own tables with the world's dates, and every row that points
// at media points at an object stored in FounderOS storage under the demo
// workspace: small generated fixtures (a valid MP4, PNG and WAV per object,
// each unique to its key, so no stored object shares a sha256 with any real
// workspace's library). Styles are generated, never imported (D23). Nothing
// starts work: the queue's one running and three queued jobs have no worker
// to claim them (machine tokens never authenticate in a demo workspace; the
// world's queue is the Render box's, demo_worker.go), and no post run is
// executed; posts are history rows. What a person queues there runs on the
// demo machines (demo_worker.go).

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/png"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/demo/media"
	"github.com/rhl/businessos-backend/internal/founderos/demo/world"
	"github.com/rhl/businessos-backend/internal/founderos/fakes"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// demoClipMP4 is a 1-second 72x128 H.264 clip (ffmpeg, faststart): the
// fixture every demo video object is made from.
const demoClipMP4 = "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAOObW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAArh0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAEgAAACAAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAIAAABAAAAAAIwbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAKABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAAB221pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAZtzdGJsAAAAw3N0c2QAAAAAAAAAAQAAALNhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAEgAgABIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDAgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAAOWF2Y0MBZAAL/+EAG2dkAAuscgRFEeXwEQAAAwABAAADABQPFCmEYAEAB2joQ4OSyLD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAGqgAAAAAAAAAGHN0dHMAAAAAAAAAAQAAAAoAAAQAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAAA4Y3R0cwAAAAAAAAAFAAAAAQAACAAAAAABAAAoAAAAAAEAABAAAAAAAwAAAAAAAAAEAAAEAAAAABxzdHNjAAAAAAAAAAEAAAABAAAACgAAAAEAAAA8c3RzegAAAAAAAAAAAAAACgAAAt8AAAAOAAAADQAAAA0AAAANAAAADQAAAA0AAAANAAAADQAAAA0AAAAUc3RjbwAAAAAAAAABAAADvgAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjIuMTIuMTAwAAAACGZyZWUAAANdbWRhdAAAArAGBf//rNxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjMgMDQ4MGNiMCAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0xNiBkZWJsb2NrPTE6MDowIGFuYWx5c2U9MHgzOjB4MTMzIG1lPXVtaCBzdWJtZT0xMCBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTI0IGNocm9tYV9tZT0xIHRyZWxsaXM9MiA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTQgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz04IGJfcHlyYW1pZD0yIGJfYWRhcHQ9MiBiX2JpYXM9MCBkaXJlY3Q9MyB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTEwIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NjAgcmM9Y3JmIG1idHJlZT0xIGNyZj00MC4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAAJ2WIgQACP/4kR8CkxoqCk7ywjVHL6N+/jBovlfS5HBM2LLhjg0yuNwAAAApBmgktiG//AEHAAAAACUGeEIcQQ/8WsQAAAAkBnhgmiG//HvAAAAAJAZ4YRohv/x7xAAAACQGeGGaIb/8e8QAAAAkBnhitSG//HvEAAAAJAZ4YzUhv/x7xAAAACQGeGO1Ib/8e8AAAAAkBnhkNSG//HvA="

// demoMedia makes and stores the fixture objects. With the filming media
// pack (demo/media, W12-14) its videos and posters come from the pack's
// screen tours instead of the 1-second fixture.
type demoMedia struct {
	st   *storage.Store
	ws   uuid.UUID
	clip []byte
	n    int
	pack *media.Pack
	used map[string]int // round-robin over each kind's pack items
}

// demoPack is the media pack DemoSeed uses: the committed one for the
// world's version when it's on this machine and verifies. Tests replace it.
var demoPack = func() (*media.Pack, string) { return media.Load(world.Version) }

// fromPack returns the next pack item of the first kind that has any, with
// its bytes, or ok false.
func (m *demoMedia) fromPack(kinds ...string) ([]byte, bool, error) {
	if m.pack == nil {
		return nil, false, nil
	}
	for _, k := range kinds {
		items := m.pack.Items(k)
		if len(items) == 0 {
			continue
		}
		it := items[m.used[k]%len(items)]
		m.used[k]++
		b, err := m.pack.Read(it)
		return b, err == nil, err
	}
	return nil, false, nil
}

// aspectKinds is the pack's video kinds for an aspect, most fitting first.
func aspectKinds(aspect string) []string {
	if aspect == "16:9" {
		return []string{media.KindTour16x9, media.KindTour9x16}
	}
	return []string{media.KindTour9x16, media.KindTour16x9}
}

// packVideo is a pack video of the aspect, or for a shoot's clips the
// pack's footage only (screen tours aren't camera footage), tagged like
// video so each object is unique; the fixture clip without one.
func (m *demoMedia) packVideo(ctx context.Context, id, name, aspect string, footage bool) (stored, error) {
	kinds := aspectKinds(aspect)
	if footage {
		kinds = []string{media.KindFootage}
	}
	b, ok, err := m.fromPack(kinds...)
	if err != nil {
		return stored{}, err
	}
	if !ok {
		return m.video(ctx, id, name)
	}
	return m.put(ctx, id, name, tagMP4(b, "pinecrest "+m.ws.String()+"/"+id+"/"+name))
}

// packPoster is a pack poster (a still from a tour) with a tEXt chunk naming
// key, so each object is unique and still a valid PNG; a generated still
// without a pack.
func (m *demoMedia) packPoster(ctx context.Context, id, name string) (stored, error) {
	b, ok, err := m.fromPack(media.KindPoster)
	if err != nil {
		return stored{}, err
	}
	if !ok {
		return m.still(ctx, id, name)
	}
	tagged, err := tagPNG(b, "pinecrest "+m.ws.String()+"/"+id+"/"+name)
	if err != nil {
		return stored{}, err
	}
	return m.put(ctx, id, name, tagged)
}

// tagMP4 appends a free box carrying tag: still a valid MP4.
func tagMP4(clip []byte, tag string) []byte {
	box := make([]byte, 8, 8+len(tag))
	binary.BigEndian.PutUint32(box, uint32(8+len(tag)))
	copy(box[4:], "free")
	return append(append(append([]byte(nil), clip...), box...), tag...)
}

// tagPNG inserts a tEXt chunk (keyword "Comment") before IEND.
func tagPNG(b []byte, tag string) ([]byte, error) {
	i := bytes.LastIndex(b, []byte("IEND"))
	if len(b) < 20 || i < 4 || !bytes.HasPrefix(b, []byte("\x89PNG\r\n\x1a\n")) {
		return nil, fmt.Errorf("a pack poster isn't a PNG")
	}
	data := append([]byte("Comment\x00"), tag...)
	chunk := make([]byte, 0, 12+len(data))
	chunk = binary.BigEndian.AppendUint32(chunk, uint32(len(data)))
	chunk = append(chunk, "tEXt"...)
	chunk = append(chunk, data...)
	chunk = binary.BigEndian.AppendUint32(chunk, crc32.ChecksumIEEE(chunk[4:]))
	at := i - 4 // the IEND chunk's length field
	return append(append(append([]byte(nil), b[:at]...), chunk...), b[at:]...), nil
}

type stored struct {
	key    string
	size   int64
	sha256 string
	md5    string
}

func (m *demoMedia) put(ctx context.Context, id, name string, b []byte) (stored, error) {
	key := objKey(m.ws, id, name)
	if _, err := m.st.Put(ctx, key, bytes.NewReader(b), storage.PutOptions{ContentType: storage.ContentTypeFor(name)}); err != nil {
		return stored{}, fmt.Errorf("store %s: %w", name, err)
	}
	m.n++
	sum := sha256.Sum256(b)
	return stored{key: key, size: int64(len(b)), sha256: hex.EncodeToString(sum[:]), md5: md5Hex(b)}, nil
}

// video is the fixture clip with a trailing free box naming key, so each
// object is unique and still a valid MP4.
func (m *demoMedia) video(ctx context.Context, id, name string) (stored, error) {
	return m.put(ctx, id, name, tagMP4(m.clip, "pinecrest "+m.ws.String()+"/"+id+"/"+name))
}

// still is a 72x128 PNG in a colour taken from its key.
func (m *demoMedia) still(ctx context.Context, id, name string) (stored, error) {
	b, err := stillBytes(m.ws.String() + id + name)
	if err != nil {
		return stored{}, err
	}
	return m.put(ctx, id, name, b)
}

// stillBytes is the 72x128 PNG for key: two bands in a colour taken from it.
func stillBytes(key string) ([]byte, error) {
	h := sha256.Sum256([]byte(key))
	img := image.NewRGBA(image.Rect(0, 0, 72, 128))
	top := color.RGBA{R: 30 + h[0]%90, G: 50 + h[1]%90, B: 70 + h[2]%90, A: 255}
	bot := color.RGBA{R: top.R / 2, G: top.G / 2, B: top.B / 2, A: 255}
	for y := 0; y < 128; y++ {
		c := top
		if y > 64+int(h[3]%40) {
			c = bot
		}
		for x := 0; x < 72; x++ {
			img.Set(x, y, c)
		}
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// audio is a quarter-second 8 kHz mono WAV with a soft tone from its key.
func (m *demoMedia) audio(ctx context.Context, id, name string) (stored, error) {
	h := sha256.Sum256([]byte(m.ws.String() + id + name))
	const rate, n = 8000, 2000
	var buf bytes.Buffer
	w := func(v any) { _ = binary.Write(&buf, binary.LittleEndian, v) }
	buf.WriteString("RIFF")
	w(uint32(36 + n*2))
	buf.WriteString("WAVEfmt ")
	w(uint32(16))
	w(uint16(1))
	w(uint16(1))
	w(uint32(rate))
	w(uint32(rate * 2))
	w(uint16(2))
	w(uint16(16))
	buf.WriteString("data")
	w(uint32(n * 2))
	period := 20 + int(h[0]%30)
	for i := 0; i < n; i++ {
		v := int16(1200)
		if (i/period)%2 == 0 {
			v = -1200
		}
		if i >= n-len(h) {
			v += int16(h[i-(n-len(h))]) // the fade-out carries the key's hash: each object is unique
		}
		w(v)
	}
	return m.put(ctx, id, name, buf.Bytes())
}

// demoOwner is the demo workspace's owner (the real account that turned it on).
func demoOwner(ctx context.Context, tx pgx.Tx, ws uuid.UUID) (string, error) {
	var owner string
	err := tx.QueryRow(ctx, `SELECT owner_id FROM workspaces WHERE id = $1`, ws).Scan(&owner)
	return owner, err
}

// editAspect is an edit's frame: long-form is 16:9, the rest 9:16.
func editAspect(e world.Edit) string {
	if e.Format == "long-form" {
		return "16:9"
	}
	return "9:16"
}

func demoID(ws uuid.UUID, kind, key string) uuid.UUID {
	return uuid.NewSHA1(ws, []byte("studio:"+kind+":"+key))
}

// DemoSeed writes the world's Studio into the demo workspace in ctx.
func DemoSeed(ctx context.Context, d *platform.Deps, w *world.World) error {
	sc, ok := platform.ScopeFrom(ctx)
	if !ok || !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "The Studio world is written only into the demo workspace.")
	}
	ws := sc.WorkspaceID
	st := storage.From(d)
	if st == nil {
		return platform.NotConfigured("Media storage", "/settings")
	}
	var already int
	if err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT count(*) FROM fos_studio_edits`).Scan(&already)
	}); err != nil {
		return err
	}
	if err := DemoSeedFakes(ctx, d, w); err != nil {
		return err
	}
	if already > 0 {
		return nil // written once; a fresh world is a fresh workspace
	}
	clip, err := base64.StdEncoding.DecodeString(demoClipMP4)
	if err != nil {
		return err
	}
	m := &demoMedia{st: st, ws: ws, clip: clip, used: map[string]int{}}
	if p, why := demoPack(); p != nil {
		m.pack = p
	} else if d.Log != nil {
		d.Log.Info("demo Studio uses its fixture media", "why", why)
	}

	// ---- media first (files), then every row in one transaction ----
	type styleMedia struct{ poster, thumb, loop stored }
	sm := map[string]styleMedia{}
	svm := map[string][]stored{}
	for _, s := range w.Styles {
		id := demoID(ws, "style", s.Key).String()
		var x styleMedia
		if x.poster, err = m.packPoster(ctx, id, "poster.png"); err != nil {
			return err
		}
		if x.thumb, err = m.packPoster(ctx, id, "thumb.png"); err != nil {
			return err
		}
		if x.loop, err = m.packVideo(ctx, id, "loop.mp4", s.Aspect, false); err != nil {
			return err
		}
		sm[s.Key] = x
		for v := 1; v <= s.Versions; v++ {
			p, err := m.packPoster(ctx, id, fmt.Sprintf("v%d-poster.png", v))
			if err != nil {
				return err
			}
			svm[s.Key] = append(svm[s.Key], p)
		}
	}
	am := map[string]stored{}
	for _, a := range w.Assets {
		id := demoID(ws, "asset", a.Key).String()
		var s stored
		switch a.Kind {
		case "music", "sfx":
			s, err = m.audio(ctx, id, slugName(a.Name)+".wav")
		default:
			s, err = m.still(ctx, id, slugName(a.Name)+".png")
		}
		if err != nil {
			return err
		}
		am[a.Key] = s
	}
	shp := map[string]stored{}
	clips := map[string][]stored{}
	for _, s := range w.Shoots {
		id := demoID(ws, "shoot", s.Key).String()
		if shp[s.Key], err = m.packPoster(ctx, id, "poster.png"); err != nil {
			return err
		}
		for c := 1; c <= s.Clips; c++ {
			v, err := m.packVideo(ctx, id, fmt.Sprintf("C%04d.mp4", c), "", true)
			if err != nil {
				return err
			}
			clips[s.Key] = append(clips[s.Key], v)
		}
	}
	type verMedia struct{ video, poster stored }
	vm := map[string][]verMedia{}
	for _, e := range w.Edits {
		n := demoVersions(e)
		id := demoID(ws, "edit", e.Key).String()
		for v := 1; v <= n; v++ {
			vid, err := m.packVideo(ctx, id, fmt.Sprintf("v%d.mp4", v), editAspect(e), false)
			if err != nil {
				return err
			}
			pos, err := m.packPoster(ctx, id, fmt.Sprintf("v%d-poster.png", v))
			if err != nil {
				return err
			}
			vm[e.Key] = append(vm[e.Key], verMedia{vid, pos})
		}
	}

	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		owner, err := demoOwner(ctx, tx, ws)
		if err != nil {
			return err
		}
		exec := func(q string, args ...any) error {
			_, err := tx.Exec(ctx, q, args...)
			return err
		}
		// Styles with their versions (D23: generated here, never imported).
		for i, s := range w.Styles {
			id := demoID(ws, "style", s.Key)
			x := sm[s.Key]
			created := w.AsOf.AddDate(0, -14+i, 0)
			approved := w.AsOf.AddDate(0, 0, -20-i*9)
			purpose := s.Description
			if len(purpose) < 10 {
				purpose = "Pinecrest's " + strings.ToLower(s.Name) + " look"
			}
			if err := exec(`INSERT INTO fos_studio_styles (id, workspace_id, slug, name, purpose, description, format, aspect, status, version,
				poster_key, thumb_key, loop_key, position, approved_at, approved_by, created_by, created_at, updated_at, family)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'ready', $9, $10, $11, $12, $13, $14, $15, $15, $16, $14, $17)`,
				id, ws, s.Slug, s.Name, purpose, s.Description, s.Format, s.Aspect, s.Versions, x.poster.key, x.thumb.key, x.loop.key,
				i, approved, owner, created, s.Slug); err != nil {
				return fmt.Errorf("style %s: %w", s.Key, err)
			}
			for v := 1; v <= s.Versions; v++ {
				at := created.Add(time.Duration(v) * 9 * 24 * time.Hour)
				var appr *time.Time
				if v == s.Versions {
					appr = &approved
				}
				if err := exec(`INSERT INTO fos_studio_style_versions (workspace_id, style_id, number, poster_key, approved_at, created_at)
					VALUES ($1, $2, $3, $4, $5, $6)`, ws, id, v, svm[s.Key][v-1].key, appr, at); err != nil {
					return fmt.Errorf("style version: %w", err)
				}
			}
		}
		// The library.
		for i, a := range w.Assets {
			s := am[a.Key]
			kind := a.Kind
			mime := "image/png"
			var dur *float64
			if kind == "music" || kind == "sfx" {
				mime = "audio/wav"
				v := 0.25
				dur = &v
			}
			used := (i * 7) % 23
			if err := exec(`INSERT INTO fos_studio_assets (id, workspace_id, kind, name, tags, storage_key, size_bytes, mime, md5, license,
				source, duration_s, width, height, used_count, last_used_at, created_by, created_at, updated_at, state)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'drop', $11, $12, $13, $14, $15, $16, $17, $17, 'active')`,
				demoID(ws, "asset", a.Key), ws, kind, a.Name, []string{kind}, s.key, s.size, mime, s.md5, a.License,
				dur, dims(mime, 72), dims(mime, 128), used, w.AsOf.AddDate(0, 0, -i%20), owner, w.AsOf.AddDate(0, -11, i)); err != nil {
				return fmt.Errorf("asset %s: %w", a.Key, err)
			}
		}
		// Footage: one uploads source, the shoots and their clips.
		src := demoID(ws, "source", "uploads")
		if err := exec(`INSERT INTO fos_studio_sources (id, workspace_id, kind, name, state, created_by, created_at) VALUES ($1, $2, 'upload', 'Uploads', 'active', $3, $4)`,
			src, ws, owner, w.AsOf.AddDate(-1, 0, 0)); err != nil {
			return err
		}
		for _, s := range w.Shoots {
			id := demoID(ws, "shoot", s.Key)
			if err := exec(`INSERT INTO fos_studio_shoots (id, workspace_id, title, shot_on, source_id, poster_key, camera, graded, brief, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, 'Sony FX30', true, $7, $8, $8)`, id, ws, s.Title, s.At, src, shp[s.Key].key,
				"Filmed at "+s.Location+". Hooks first, then the walkthrough takes.", s.At); err != nil {
				return fmt.Errorf("shoot %s: %w", s.Key, err)
			}
			for c, v := range clips[s.Key] {
				at := s.At.Add(time.Duration(c) * 3 * time.Minute)
				if err := exec(`INSERT INTO fos_studio_clips (workspace_id, source_id, shoot_id, media, origin, storage_key, filename, size_bytes, md5, sha256,
					mime, duration_ms, width, height, fps, vcodec, has_audio, camera, captured_at, captured_time, stable_at, index_state, position, first_seen_at, created_at, updated_at)
					VALUES ($1, $2, $3, 'video', 'upload', $4, $5, $6, $7, $8, 'video/mp4', 1000, 72, 128, 10, 'h264', false, 'Sony FX30', $9, 'exact', $9, 'indexed', $10, $9, $9, $9)`,
					ws, src, id, v.key, fmt.Sprintf("C%04d.mp4", c+1), v.size, v.md5, v.sha256, at, c); err != nil {
					return fmt.Errorf("clip: %w", err)
				}
			}
		}
		// Ideas.
		ideaIDs := map[string]uuid.UUID{}
		for _, idea := range w.Ideas {
			id := demoID(ws, "idea", idea.Key)
			ideaIDs[idea.Key] = id
			if err := exec(`INSERT INTO fos_studio_ideas (id, workspace_id, title, day, pillar, hook, body, format, cta, type, length_s, platforms, created_by, created_at, updated_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, 'Talking head', 'Comment GUIDE for the setup', 'main', 45, $8, $9, $10, $10)`,
				id, ws, idea.Title, idea.Day, idea.Pillar, idea.Hook,
				"Open on the result, show the three steps on screen, end on the number.", []string{"instagram", "tiktok"}, owner, idea.At); err != nil {
				return fmt.Errorf("idea %s: %w", idea.Key, err)
			}
		}
		styleIDs := map[string]uuid.UUID{}
		for _, s := range w.Styles {
			styleIDs[s.Key] = demoID(ws, "style", s.Key)
		}
		// Edits, their shoots, versions, notes and posts.
		used := map[string]bool{}
		entry := func(day time.Time, edit, idea *uuid.UUID, platforms []string) error {
			key := day.Format("2006-01-02")
			pos := 1
			if used[key+"#1"] {
				pos = 2
			}
			if used[key+"#2"] {
				return nil
			}
			used[fmt.Sprintf("%s#%d", key, pos)] = true
			return exec(`INSERT INTO fos_studio_entries (workspace_id, edit_id, idea_id, day, position, platforms, time, created_by, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, '09:00', $7, $8)`, ws, edit, idea, day, pos, platforms, owner, day.AddDate(0, 0, -5))
		}
		for i, e := range w.Edits {
			id := demoID(ws, "edit", e.Key)
			stage, progress := "in_edit", (*float64)(nil)
			switch e.State {
			case "posted":
				stage = "posted"
			case "review":
				stage = "review"
			case "running":
				p := 0.62
				progress = &p
			}
			var ideaID, approvedAt, approvedBy *string
			var approvedVer *int
			if e.Idea != "" {
				s := ideaIDs[e.Idea].String()
				ideaID = &s
			}
			vers := vm[e.Key]
			if stage == "posted" {
				n := len(vers)
				approvedVer = &n
				a := e.At.Add(20 * time.Hour).Format(time.RFC3339)
				approvedAt, approvedBy = &a, &owner
			}
			pillar := w.Ideas[i%len(w.Ideas)].Pillar
			if err := exec(`INSERT INTO fos_studio_edits (id, workspace_id, kind, name, name_state, format, stage, progress, stage_changed_at, idea_id, style_id,
				owner_user_id, handoff, pillar, approved_version, approved_at, approved_by, created_by, created_at, updated_at)
				VALUES ($1, $2, 'video', $3, 'final', $4, $5, $6, $7, $8, $9, $10, 'team', $11, $12, $13, $14, $10, $15, $7)`,
				id, ws, clip80(e.Name), e.Format, stage, progress, e.At.Add(time.Duration(len(vers))*6*time.Hour), ideaID, styleIDs[e.Style],
				owner, pillar, approvedVer, approvedAt, approvedBy, e.At); err != nil {
				return fmt.Errorf("edit %s: %w", e.Key, err)
			}
			if err := exec(`INSERT INTO fos_studio_edit_shoots (workspace_id, edit_id, shoot_id, position) VALUES ($1, $2, $3, 0)`,
				ws, id, demoID(ws, "shoot", e.Shoot)); err != nil {
				return err
			}
			for v, x := range vers {
				at := e.At.Add(time.Duration(v) * 6 * time.Hour)
				if err := exec(`INSERT INTO fos_studio_versions (workspace_id, edit_id, number, video_key, poster_key, duration_s, seen_at, created_at)
					VALUES ($1, $2, $3, $4, $5, $6, $7, $7)`, ws, id, v+1, x.video.key, x.poster.key, e.DurationS, at); err != nil {
					return fmt.Errorf("version: %w", err)
				}
			}
			if len(vers) > 0 {
				for k, body := range e.Notes {
					status := "resolved"
					var resolvedAt any
					if stage == "posted" || k < len(e.Notes)-1 {
						resolvedAt = e.At.Add(time.Duration(len(vers)) * 6 * time.Hour)
					} else {
						status = "open"
					}
					if status == "resolved" && resolvedAt == nil {
						resolvedAt = e.At
					}
					at := 1200 + k*3700
					if err := exec(`INSERT INTO fos_studio_notes (workspace_id, edit_id, version, at_ms, body, status, author_kind, author_user_id, resolved_by, resolved_at, created_at, updated_at)
						VALUES ($1, $2, $3, $4, $5, $6, 'user', $7, $8, $9, $10, $10)`, ws, id, max(1, len(vers)-1+k%2), at, body, status, owner,
						nilIf(status != "resolved", owner), resolvedAt, e.At.Add(time.Duration(k+1)*2*time.Hour)); err != nil {
						return fmt.Errorf("note: %w", err)
					}
				}
			}
			if stage == "posted" {
				p, ok := w.PostByKey(e.Post)
				if !ok {
					return fmt.Errorf("edit %s names no post", e.Key)
				}
				account := ""
				for _, a := range w.Accounts {
					if a.Platform == p.Platform {
						account = a.Handle
					}
				}
				if err := exec(`INSERT INTO fos_studio_posts (workspace_id, edit_id, platform, account, post_type, posted_on, views, views_at, cta, source, created_by, created_at)
					VALUES ($1, $2, $3, $4, 'main', $5, $6, $7, 'Comment GUIDE for the setup', 'post_run', $8, $9)`,
					ws, id, p.Platform, account, p.At, p.Views, w.AsOf.Add(6*time.Hour), owner, p.At); err != nil {
					return fmt.Errorf("post: %w", err)
				}
				if !p.At.Before(w.AsOf.AddDate(0, 0, -30)) {
					if err := entry(p.At.Truncate(24*time.Hour), &id, nil, []string{p.Platform}); err != nil {
						return err
					}
				}
			}
		}
		// The month ahead: planned ideas on the calendar.
		for _, idea := range w.Ideas {
			if idea.Day == nil {
				continue
			}
			id := ideaIDs[idea.Key]
			if err := entry(*idea.Day, nil, &id, []string{"instagram", "tiktok"}); err != nil {
				return err
			}
		}
		// The queue: one running, three waiting their turn. No real worker
		// can claim them (W12-08); DemoSeedWorkers puts them on the Render
		// box, which is busy with the running one (demo_worker.go).
		lines := []string{"Cutting the hook to the beat", "", "", ""}
		n := 0
		for _, e := range w.Edits {
			if e.State != "running" && e.State != "queued" {
				continue
			}
			id := demoID(ws, "edit", e.Key)
			status := "queued"
			var claimed any
			var line *string
			if e.State == "running" {
				status = "running"
				claimed = e.At.Add(40 * time.Minute)
				l := lines[0]
				line = &l
			}
			payload, _ := json.Marshal(JobPayload{ShootIDs: []uuid.UUID{demoID(ws, "shoot", e.Shoot)}, Format: e.Format, OwnerUserID: owner, NoteIDs: []uuid.UUID{}, Shots: []ShotPin{}})
			var idea *uuid.UUID
			if e.Idea != "" {
				x := ideaIDs[e.Idea]
				idea = &x
			}
			if err := exec(`INSERT INTO fos_studio_jobs (workspace_id, kind, status, edit_id, style_id, style_version, idea_id, payload, requested_by_kind,
				requested_by_id, status_line, claimed_at, created_at)
				VALUES ($1, 'start_edit', $2, $3, $4, 1, $5, $6, 'user', $7, $8, $9, $10)`,
				ws, status, id, styleIDs[e.Style], idea, payload, owner, line, claimed, e.At); err != nil {
				return fmt.Errorf("job: %w", err)
			}
			n++
		}
		if n != 4 {
			return fmt.Errorf("the queue has %d jobs, want 4", n)
		}
		return nil
	})
}

// demoVersions is how many rendered versions an edit has: none before its
// first render, the world's count once it's in review or posted.
func demoVersions(e world.Edit) int {
	switch e.State {
	case "posted", "review":
		return max(1, e.Versions)
	}
	return 0
}

// DemoSeedWorkers registers Studio's workers on the demo workspace's
// studio_worker computers (Compute's seed makes those). It is safe to run
// again; without the computers it writes nothing.
func DemoSeedWorkers(ctx context.Context, d *platform.Deps, w *world.World) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Studio workers are seeded only in the demo workspace.")
	}
	c := compute.From(d)
	if c == nil {
		return nil
	}
	list, err := c.List(ctx, compute.Filter{Role: compute.RoleStudioWorker})
	if err != nil {
		return err
	}
	sc, _ := platform.ScopeFrom(ctx)
	if err := d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		for _, cm := range list.Items {
			kind := "cloud"
			canGrade := false
			if cm.Kind == compute.KindMac {
				kind, canGrade = "mac", true
			}
			if _, err := tx.Exec(ctx, `INSERT INTO fos_studio_workers (workspace_id, computer_id, kind, can_grade, caps, bundle_version, ready_at, setup_step, size, created_at)
				VALUES ($1, $2, $3, $4, $5, $6, $7, 7, $8, $7) ON CONFLICT (computer_id) DO NOTHING`,
				sc.WorkspaceID, cm.ID, kind, canGrade, workerCaps(kind), demoBundle, w.AsOf.AddDate(0, -10, 0), nilIf(kind != "cloud", "large")); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	// The world's queue is the Render box's (demo_worker.go).
	return DemoAttachQueue(ctx, d, w)
}

func workerCaps(kind string) []string {
	if kind == "mac" {
		return []string{"edit", "render", "grade", "post"}
	}
	return []string{"edit", "render"}
}

// DemoAdvance reads the day's views on the latest posts.
func DemoAdvance(ctx context.Context, d *platform.Deps, w *world.World, day time.Time) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Only the demo workspace advances.")
	}
	at := day.Truncate(24 * time.Hour).Add(6 * time.Hour)
	return d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE fos_studio_posts SET views = views + greatest(1, views / (40 + (posted_on - $1::date) * -3)), views_at = $2
			WHERE posted_on >= $1::date - 21 AND (views_at IS NULL OR views_at < $2)`, at, at)
		return err
	})
}

// DemoSeedFakes puts the world's owned accounts on the posting fake a demo
// workspace reads (in memory, so the boot runs it again); Studio's rows and
// media are in the database and storage. With FOS_FAKES=zernio the fake is
// also the install's test fake, and its own accounts stay.
func DemoSeedFakes(ctx context.Context, d *platform.Deps, w *world.World) error {
	if !d.InDemo(ctx) {
		return platform.Forbidden("demo_only", "Only the demo workspace.")
	}
	// A world made before the demo machines ran (2026-11-25) gets its queue
	// put on the Render box here, at boot; after that it's a no-op.
	if err := DemoAttachQueue(ctx, d, w); err != nil {
		return err
	}
	s := From(d)
	if s == nil || d.Clients.InstallFake("zernio") {
		return nil
	}
	z := s.DemoZernio()
	if z == nil {
		return nil
	}
	acc := map[string]fakes.ZernioAccount{}
	for _, a := range w.Accounts {
		acc[a.Platform] = fakes.ZernioAccount{ID: "acc_" + a.Platform + "_" + slugName(strings.TrimPrefix(a.Handle, "@")), Name: a.Handle, Platform: a.Platform}
	}
	z.SetAccounts(acc)
	return nil
}

func md5Hex(b []byte) string {
	sum := md5.Sum(b)
	return hex.EncodeToString(sum[:])
}

func slugName(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == ' ' || r == '-':
			b.WriteByte('-')
		}
	}
	return strings.Trim(b.String(), "-")
}

func clip80(s string) string {
	if len(s) <= 80 {
		return s
	}
	return strings.TrimSpace(s[:80])
}

func dims(mime string, v int) *int {
	if mime == "image/png" {
		return &v
	}
	return nil
}

func nilIf(cond bool, v string) *string {
	if cond {
		return nil
	}
	return &v
}
