package brain

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime/multipart"
	"path"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/brain/fetch"
	"github.com/rhl/businessos-backend/internal/founderos/oe"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// File routing (§6.6): text types up to 1 MB go to /api/ingest as text;
// PDF, audio and images go to /api/assets as base64; anything else is 415.
var (
	textExts  = map[string]string{".md": "text/markdown", ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json", ".html": "text/html"}
	assetExts = map[string]string{".pdf": "application/pdf", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav",
		".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
	nodeRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$`)
)

// TextInput is POST /brain/ingest/text.
type TextInput struct {
	Title string  `json:"title"`
	Text  string  `json:"text"`
	Node  *string `json:"node"`
}

// URLInput is POST /brain/ingest/url.
type URLInput struct {
	URL  string  `json:"url"`
	Node *string `json:"node"`
}

func checkNode(node *string) (*string, error) {
	if node == nil || strings.TrimSpace(*node) == "" {
		return nil, nil
	}
	n := strings.TrimSpace(*node)
	if !nodeRe.MatchString(n) {
		return nil, platform.BadRequest("invalid_node", "That brain node isn't valid.")
	}
	return &n, nil
}

func clip(s string, n int) string {
	if len([]rune(s)) <= n {
		return s
	}
	return string([]rune(s)[:n])
}

// requireIngest refuses with the honest state: 503 when the brain isn't
// set up. A brain that's down still takes the attempt, so the log keeps
// the real error (and Retry works later).
func (s *Service) requireIngest(ctx context.Context) error {
	if !s.oeConfigured(ctx) {
		return platform.NotConfigured("The brain (OptimalEngine)", SetupOE)
	}
	return nil
}

func (s *Service) store() (*storage.Store, error) {
	st := storage.From(s.d)
	if st == nil {
		return nil, platform.NotConfigured("Media storage (FOS_STORAGE_DIR)", "")
	}
	return st, nil
}

// IngestText is POST /brain/ingest/text: the text is kept in storage (so
// Retry can resend it), then sent to /api/ingest.
func (s *Service) IngestText(ctx context.Context, in TextInput) (Ingest, error) {
	title := strings.TrimSpace(in.Title)
	if title == "" || len([]rune(title)) > 300 {
		return Ingest{}, platform.BadRequest("invalid_title", "Give it a title of 1 to 300 characters.")
	}
	if strings.TrimSpace(in.Text) == "" {
		return Ingest{}, platform.BadRequest("text_required", "Paste some text to add.")
	}
	if len(in.Text) > TextMaxBytes {
		return Ingest{}, &platform.Error{Status: 413, Code: "too_large", Message: "Text is capped at 1 MB; split it into parts."}
	}
	node, err := checkNode(in.Node)
	if err != nil {
		return Ingest{}, err
	}
	if err := s.requireIngest(ctx); err != nil {
		return Ingest{}, err
	}
	row := Ingest{ID: uuid.New(), Kind: IngestText, Title: title, OENode: node}
	n := int64(len(in.Text))
	mime := "text/plain"
	row.Bytes, row.Mime = &n, &mime
	if err := s.keep(ctx, &row, "text.md", strings.NewReader(in.Text)); err != nil {
		return Ingest{}, err
	}
	row, err = s.begin(ctx, row)
	if err != nil {
		return Ingest{}, err
	}
	job := s.events().StartIngest(ctx, ingestSource(row.Kind, nil, nil), 1) // 2.2 B-57
	out, err := s.sendText(ctx, row, oe.IngestInput{Text: in.Text, Title: title, Node: deref(node)})
	job.ItemDone()
	if err != nil {
		return out, err
	}
	return out, nil
}

// IngestURL is POST /brain/ingest/url: Go fetches one page through the
// guard (§6.6), cleans it, and ingests the text with the final URL as its
// source_id.
func (s *Service) IngestURL(ctx context.Context, in URLInput) (Ingest, error) {
	raw := strings.TrimSpace(in.URL)
	if raw == "" || len(raw) > 2048 {
		return Ingest{}, platform.BadRequest("url_required", "Give a web address of up to 2,048 characters.")
	}
	node, err := checkNode(in.Node)
	if err != nil {
		return Ingest{}, err
	}
	if err := s.requireIngest(ctx); err != nil {
		return Ingest{}, err
	}
	page, err := s.fetchPage(ctx, raw, fetch.Options{MaxBytes: s.cfg.URLFetchMaxBytes, Policy: s.FetchPolicy})
	if err != nil {
		return Ingest{}, err
	}
	row := Ingest{ID: uuid.New(), Kind: IngestURL, Title: clip(page.Title, 300), SourceURL: &page.FinalURL, OENode: node}
	if strings.TrimSpace(row.Title) == "" {
		row.Title = clip(page.FinalURL, 300)
	}
	n := int64(len(page.Text))
	row.Bytes, row.Mime = &n, &page.ContentType
	if err := s.keep(ctx, &row, "page.txt", strings.NewReader(page.Text)); err != nil {
		return Ingest{}, err
	}
	row, err = s.begin(ctx, row)
	if err != nil {
		return Ingest{}, err
	}
	job := s.events().StartIngest(ctx, ingestSource(row.Kind, nil, row.SourceURL), 1) // 2.2 B-57
	defer job.ItemDone()
	return s.sendText(ctx, row, oe.IngestInput{Text: page.Text, Title: row.Title, Node: deref(node), SourceID: page.FinalURL})
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// keep stores an ingest's original at <ws>/brain/<ingest id>/<name> (§6.14).
func (s *Service) keep(ctx context.Context, row *Ingest, name string, r io.Reader) error {
	st, err := s.store()
	if err != nil {
		return err
	}
	sc, _ := platform.ScopeFrom(ctx)
	key, err := storage.Key(sc.WorkspaceID, Module, row.ID.String(), name)
	if err != nil {
		return platform.BadRequest("invalid_filename", "That file name can't be stored.")
	}
	if _, err := st.Put(ctx, key, r, storage.PutOptions{ContentType: storage.ContentTypeFor(name)}); err != nil {
		return err
	}
	row.storageKey = &key
	return nil
}

// begin writes the ingest row (sending) and its activity entry.
func (s *Service) begin(ctx context.Context, row Ingest) (Ingest, error) {
	sc, _ := platform.ScopeFrom(ctx)
	if sc.UserID != "" {
		u := sc.UserID
		row.CreatedBy = &u
	} else if _, id := sc.ActorRef(); id != "" {
		row.CreatedBy = &id
	}
	var out Ingest
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if out, err = insertIngest(ctx, tx, sc.WorkspaceID, row); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicBrain, Type: "brain.ingest_started", SubjectKind: "brain_ingest",
			SubjectID: out.ID.String(), Summary: "Adding " + clip(out.Title, 120) + " to the brain.", Data: map[string]any{"kind": out.Kind, "status": out.Status}})
		return err
	})
	return out, err
}

// finish records an ingest's outcome with its activity entry; a failure
// keeps OE's real error.
func (s *Service) finish(ctx context.Context, id uuid.UUID, signal string, cause error) (Ingest, error) {
	status, typ := IngestIndexed, "brain.ingest_indexed"
	var sig, code, msg *string
	if signal != "" {
		sig = &signal
	}
	if cause != nil {
		status, typ = IngestFailed, "brain.ingest_failed"
		pe := platform.AsError(oeFail(cause))
		c, m := pe.Code, clip(pe.Message, 2000)
		if m == "" {
			m = clip(cause.Error(), 2000)
		}
		code, msg = &c, &m
	}
	var out Ingest
	err := s.d.Tx(context.WithoutCancel(ctx), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if out, err = finishIngest(ctx, tx, id, status, sig, code, msg, s.d.Now()); err != nil {
			return err
		}
		summary := clip(out.Title, 120) + " is in the brain."
		if cause != nil {
			summary = "Adding " + clip(out.Title, 120) + " failed: " + clip(*msg, 200)
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicBrain, Type: typ, SubjectKind: "brain_ingest",
			SubjectID: out.ID.String(), Summary: summary, Data: map[string]any{"kind": out.Kind, "status": out.Status}})
		return err
	})
	if cause == nil {
		sc, _ := platform.ScopeFrom(ctx)
		if err == nil && out.Status == IngestIndexed {
			// W06-20 (a): announce it before the read is dropped, so its
			// department comes from the read the page already holds.
			s.learnedIndexed(context.WithoutCancel(ctx), out)
			// 2.2 B-58: refresh soon, so the new page's node.added comes
			// from the real graph (a burst of ingests is one diff).
			s.events().Touch(ctx)
		}
		s.forget(sc.WorkspaceID)
	}
	return out, err
}

// sendText sends one text ingest and records the outcome. An OE failure is
// a 502 oe_failed with OE's message; the row stays failed for Retry.
func (s *Service) sendText(ctx context.Context, row Ingest, in oe.IngestInput) (Ingest, error) {
	signal, cause := s.oeIngest(ctx, in)
	out, err := s.finish(ctx, row.ID, signal, cause)
	if err != nil {
		return out, err
	}
	if cause != nil {
		pe := platform.AsError(oeFail(cause))
		return out, &platform.Error{Status: pe.Status, Code: pe.Code, Message: pe.Message, Detail: map[string]any{"ingest": out}, Setup: pe.Setup, Cause: cause}
	}
	return out, nil
}

func (s *Service) oeIngest(ctx context.Context, in oe.IngestInput) (string, error) {
	api, ws, err := s.conn(ctx)
	if err != nil {
		return "", err
	}
	c, cancel := context.WithTimeout(ctx, IngestTimeout)
	defer cancel()
	res, err := api.Ingest(c, ws, in)
	s.meterOE(ctx, "ingest", 1)
	if err != nil {
		return "", err
	}
	if res.SignalID == "" {
		return "", platform.UpstreamFailed("OptimalEngine", fmt.Errorf("ingest answered without a signal_id"))
	}
	return res.SignalID, nil
}

func (s *Service) oeAsset(ctx context.Context, name string, data []byte) (string, error) {
	api, ws, err := s.conn(ctx)
	if err != nil {
		return "", err
	}
	c, cancel := context.WithTimeout(ctx, IngestTimeout)
	defer cancel()
	raw, err := api.UploadAsset(c, ws, name, data)
	s.meterOE(ctx, "assets", 1)
	if len(data) > 5<<20 {
		// OE's JSON body limit for base64 assets is unverified (M07 Q3).
		s.d.Log.Info("fos brain: asset upload over 5 MB", "bytes", len(data), "ok", err == nil)
	}
	if err != nil {
		return "", err
	}
	var r struct {
		SignalID string `json:"signal_id"`
		AssetID  string `json:"asset_id"`
		ID       string `json:"id"`
	}
	_ = json.Unmarshal(raw, &r)
	return orStr(orStr(r.SignalID, r.AssetID), orStr(r.ID, "asset")), nil
}

// upload is one validated file of a multipart ingest.
type upload struct {
	name, mime, route string
	data              []byte
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9._ -]+`)

// safeName is a storable file name.
func safeName(name string) string {
	n := path.Base(strings.ReplaceAll(name, "\\", "/"))
	n = unsafeName.ReplaceAllString(n, "-")
	n = strings.TrimLeft(strings.TrimSpace(n), ".")
	if n == "" || n == "/" {
		n = "file"
	}
	if len(n) > 200 {
		ext := path.Ext(n)
		n = n[:200-len(ext)] + ext
	}
	return n
}

// IngestFiles is POST /brain/ingest/file: every file is checked first (at
// most 10; each under the upload cap; a known type), stored, then sent in
// the background; the rows start as sending and their changes go out on
// the brain topic.
func (s *Service) IngestFiles(ctx context.Context, files []*multipart.FileHeader, node *string) ([]Ingest, error) {
	if len(files) == 0 {
		return nil, platform.BadRequest("files_required", "Choose at least one file.")
	}
	if len(files) > MaxFiles {
		return nil, platform.BadRequest("too_many_files", "Add at most 10 files at a time.")
	}
	n, err := checkNode(node)
	if err != nil {
		return nil, err
	}
	if err := s.requireIngest(ctx); err != nil {
		return nil, err
	}
	var ups []upload
	for _, fh := range files {
		name := safeName(fh.Filename)
		ext := strings.ToLower(path.Ext(name))
		if fh.Size > s.cfg.UploadMaxBytes {
			return nil, &platform.Error{Status: 413, Code: "too_large", Message: fmt.Sprintf("%s is over %d MB.", name, s.cfg.UploadMaxBytes>>20)}
		}
		u := upload{name: name}
		switch {
		case textExts[ext] != "":
			if fh.Size > TextMaxBytes {
				return nil, &platform.Error{Status: 413, Code: "too_large", Message: name + " is over 1 MB; text files are sent as text and capped at 1 MB."}
			}
			u.mime, u.route = textExts[ext], "text"
		case assetExts[ext] != "":
			u.mime, u.route = assetExts[ext], "asset"
		default:
			return nil, &platform.Error{Status: 415, Code: "unsupported_media_type",
				Message: name + " isn't a type the brain takes: text (.md, .txt, .csv, .json, .html), PDF, audio (.mp3, .m4a, .wav) or images (.png, .jpg, .webp)."}
		}
		f, err := fh.Open()
		if err != nil {
			return nil, platform.BadRequest("bad_upload", "A file couldn't be read: "+err.Error())
		}
		u.data, err = io.ReadAll(io.LimitReader(f, s.cfg.UploadMaxBytes+1))
		f.Close()
		if err != nil {
			return nil, platform.BadRequest("bad_upload", "A file couldn't be read: "+err.Error())
		}
		if int64(len(u.data)) > s.cfg.UploadMaxBytes {
			return nil, &platform.Error{Status: 413, Code: "too_large", Message: fmt.Sprintf("%s is over %d MB.", name, s.cfg.UploadMaxBytes>>20)}
		}
		if u.route == "text" && !utf8.Valid(u.data) {
			return nil, &platform.Error{Status: 415, Code: "unsupported_media_type", Message: name + " isn't UTF-8 text."}
		}
		ups = append(ups, u)
	}
	var out []Ingest
	// 2.2 B-57: one ingest job for the batch, total the files in it.
	source := "uploads"
	if len(ups) == 1 {
		name := ups[0].name
		source = ingestSource(IngestFile, &name, nil)
	}
	job := s.events().StartIngest(ctx, source, len(ups))
	sent := 0
	defer func() { job.Settle(sent) }()
	for _, u := range ups {
		size := int64(len(u.data))
		mime, name := u.mime, u.name
		title := strings.TrimSuffix(name, path.Ext(name))
		if strings.TrimSpace(title) == "" {
			title = name
		}
		row := Ingest{ID: uuid.New(), Kind: IngestFile, Title: clip(title, 300), Filename: &name, Mime: &mime, Bytes: &size, OENode: n}
		if err := s.keep(ctx, &row, name, bytes.NewReader(u.data)); err != nil {
			return out, err
		}
		row, err := s.begin(ctx, row)
		if err != nil {
			return out, err
		}
		out = append(out, row)
		sent++
		s.background(ctx, func(bctx context.Context) {
			defer job.ItemDone()
			var signal string
			var cause error
			if u.route == "text" {
				signal, cause = s.oeIngest(bctx, oe.IngestInput{Text: string(u.data), Title: row.Title, Node: deref(n), SourceID: "upload:" + name})
			} else {
				signal, cause = s.oeAsset(bctx, name, u.data)
			}
			if _, err := s.finish(bctx, row.ID, signal, cause); err != nil {
				s.d.Log.Warn("fos brain: ingest finish", "ingest", row.ID, "err", err)
			}
		})
	}
	return out, nil
}

// background runs f with the request's scope after the request ends.
func (s *Service) background(ctx context.Context, f func(context.Context)) {
	bctx := context.WithoutCancel(ctx)
	s.jobs.Add(1)
	go func() {
		defer s.jobs.Done()
		c, cancel := context.WithTimeout(bctx, 2*IngestTimeout)
		defer cancel()
		f(c)
	}()
}

// ListIngests is GET /brain/ingests.
func (s *Service) ListIngests(ctx context.Context, status string, p platform.Page) ([]Ingest, *string, error) {
	switch status {
	case "", IngestSending, IngestIndexed, IngestFailed:
	default:
		return nil, nil, platform.BadRequest("invalid_status", "status is sending, indexed or failed.")
	}
	var cur struct {
		At time.Time `json:"t"`
		ID uuid.UUID `json:"i"`
	}
	var before *time.Time
	var beforeID *uuid.UUID
	if p.Cursor != "" {
		if err := platform.DecodeCursor(p.Cursor, &cur); err != nil {
			return nil, nil, err
		}
		before, beforeID = &cur.At, &cur.ID
	}
	var out []Ingest
	err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		out, err = listIngests(ctx, tx, status, before, beforeID, p.Limit+1)
		return err
	})
	if err != nil {
		return nil, nil, err
	}
	var next *string
	if len(out) > p.Limit {
		out = out[:p.Limit]
		last := out[len(out)-1]
		c := platform.EncodeCursor(map[string]any{"t": last.CreatedAt, "i": last.ID})
		next = &c
	}
	return out, next, nil
}

// RetryIngest is POST /brain/ingests/:id/retry: a failed ingest is sent
// again from its stored original (a website is fetched again). Anyone may
// retry their own; someone else's needs manager (§5.1). It answers 202
// with the row back at sending; the outcome goes out on the brain topic.
func (s *Service) RetryIngest(ctx context.Context, id uuid.UUID) (Ingest, error) {
	sc, _ := platform.ScopeFrom(ctx)
	var row Ingest
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		row, err = getIngest(ctx, tx, id)
		return err
	}); err != nil {
		return row, err
	}
	if row.CreatedBy == nil || *row.CreatedBy != sc.UserID {
		if !sc.Role.AtLeast(platform.RoleManager) {
			return row, platform.Forbidden("role_required", "Retrying someone else's ingest needs the manager role.")
		}
	}
	if row.Status != IngestFailed {
		return row, platform.Conflict("not_failed", "Only a failed ingest can be retried; this one is "+row.Status+".")
	}
	if err := s.requireIngest(ctx); err != nil {
		return row, err
	}
	var data []byte
	if row.Kind != IngestURL {
		if row.storageKey == nil {
			return row, platform.Conflict("no_original", "The original of this ingest wasn't kept, so it can't be retried; add it again.")
		}
		st, err := s.store()
		if err != nil {
			return row, err
		}
		rc, _, err := st.Get(ctx, *row.storageKey, nil)
		if err != nil {
			return row, platform.Conflict("no_original", "The original of this ingest is gone, so it can't be retried; add it again.")
		}
		data, err = io.ReadAll(rc)
		rc.Close()
		if err != nil {
			return row, err
		}
	}
	var out Ingest
	if err := s.d.Tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if out, err = finishIngest(ctx, tx, id, IngestSending, nil, nil, nil, s.d.Now()); err != nil {
			return err
		}
		_, err = s.d.Activity.Write(ctx, tx, platform.Entry{Topic: platform.TopicBrain, Type: "brain.ingest_retried", SubjectKind: "brain_ingest",
			SubjectID: id.String(), Summary: "Retrying " + clip(out.Title, 120) + ".", Data: map[string]any{"kind": out.Kind, "status": out.Status}})
		return err
	}); err != nil {
		return out, err
	}
	job := s.events().StartIngest(ctx, ingestSource(row.Kind, row.Filename, row.SourceURL), 1) // 2.2 B-57
	s.background(ctx, func(bctx context.Context) {
		defer job.ItemDone()
		var signal string
		var cause error
		switch {
		case row.Kind == IngestURL && row.SourceURL != nil:
			page, err := s.fetchPage(bctx, *row.SourceURL, fetch.Options{MaxBytes: s.cfg.URLFetchMaxBytes, Policy: s.FetchPolicy})
			if err != nil {
				cause = err
				break
			}
			signal, cause = s.oeIngest(bctx, oe.IngestInput{Text: page.Text, Title: row.Title, Node: deref(row.OENode), SourceID: page.FinalURL})
		case row.Kind == IngestFile && row.Filename != nil && assetExts[strings.ToLower(path.Ext(*row.Filename))] != "":
			signal, cause = s.oeAsset(bctx, *row.Filename, data)
		default:
			src := ""
			if row.Filename != nil {
				src = "upload:" + *row.Filename
			}
			signal, cause = s.oeIngest(bctx, oe.IngestInput{Text: string(data), Title: row.Title, Node: deref(row.OENode), SourceID: src})
		}
		if _, err := s.finish(bctx, id, signal, cause); err != nil {
			s.d.Log.Warn("fos brain: retry finish", "ingest", id, "err", err)
		}
	})
	return out, nil
}
