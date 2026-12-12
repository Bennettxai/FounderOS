package studio

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
	"github.com/rhl/businessos-backend/internal/founderos/usage"
)

// uploadLimit is the per-purpose size cap (§4, 190).
var uploadLimit = map[string]int64{
	"footage": 20 << 30, "asset": 2 << 30, "style_source": 2 << 30, "worker_output": 50 << 30,
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// safeName makes a storage-safe file name (keys refuse dots first, slashes
// and control bytes).
func safeName(n string) string {
	n = path.Base(strings.ReplaceAll(n, "\\", "/"))
	n = unsafeName.ReplaceAllString(n, "_")
	n = strings.TrimLeft(n, "._")
	if n == "" {
		n = "file"
	}
	if len(n) > 200 {
		ext := path.Ext(n)
		n = n[:200-len(ext)] + ext
	}
	return n
}

// objKey is a Studio storage key <ws>/studio/<id>/<name> (SPEC §6.14 keys
// have four segments; §6.14's sub-folders become an id prefix).
func objKey(ws uuid.UUID, id, name string) string {
	return ws.String() + "/" + Module + "/" + id + "/" + safeName(name)
}

func creatorOf(ctx context.Context) (kind, id string) {
	sc, _ := platform.ScopeFrom(ctx)
	if sc.Actor == platform.ActorMachine {
		if w, ok := ctx.Value(workerKey{}).(Worker); ok {
			return "worker", w.ID.String()
		}
		return "worker", sc.MachineID.String()
	}
	return "user", sc.UserID
}

// OpenUpload is POST /uploads (session: footage, asset, style_source;
// worker: worker_output).
func (s *Service) OpenUpload(ctx context.Context, in UploadCreate, worker bool) (UploadOpened, error) {
	if worker {
		in.Purpose = "worker_output"
	} else if in.Purpose == "worker_output" {
		return UploadOpened{}, platform.BadRequest("invalid_purpose", "purpose is footage, asset or style_source.")
	}
	limit, ok := uploadLimit[in.Purpose]
	if !ok {
		return UploadOpened{}, platform.BadRequest("invalid_purpose", "purpose is footage, asset or style_source.")
	}
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 255 {
		return UploadOpened{}, platform.BadRequest("invalid_name", "name is 1 to 255 characters.")
	}
	if in.SizeBytes < 0 || in.SizeBytes > limit {
		return UploadOpened{}, platform.BadRequest("upload_too_large", fmt.Sprintf("That file is over the %d GB limit for %s.", limit>>30, strings.ReplaceAll(in.Purpose, "_", " ")))
	}
	if s.store() == nil {
		return UploadOpened{}, platform.NotConfigured("Media storage", "/settings")
	}
	ct := strings.TrimSpace(in.ContentType)
	if ct == "" {
		ct = storage.ContentTypeFor(name)
	}
	parts := int((in.SizeBytes + ChunkBytes - 1) / ChunkBytes)
	if parts < 1 {
		parts = 1
	}
	sc, _ := platform.ScopeFrom(ctx)
	kind, by := creatorOf(ctx)
	id := uuid.New()
	key := objKey(sc.WorkspaceID, "upload-"+id.String(), name)
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return insertUpload(ctx, tx, sc.WorkspaceID, id, in.Purpose, name, in.SizeBytes, ct, parts, key, kind, by, s.now().Add(UploadTTL))
	})
	return UploadOpened{ID: id, ChunkBytes: ChunkBytes, PartsTotal: parts}, err
}

func (s *Service) ownUpload(ctx context.Context, tx pgx.Tx, id uuid.UUID) (uploadRow, error) {
	u, err := lockUpload(ctx, tx, id)
	if err != nil {
		return u, err
	}
	kind, by := creatorOf(ctx)
	if u.CreatedByKind != kind || deref(u.CreatedByID) != by {
		return u, platform.NotFound()
	}
	return u, nil
}

// PutPart is PUT /uploads/:id/parts/:n: exactly chunk_bytes, the last part
// may be shorter.
func (s *Service) PutPart(ctx context.Context, id uuid.UUID, n int, r io.Reader) (PartResult, error) {
	st := s.store()
	if st == nil {
		return PartResult{}, platform.NotConfigured("Media storage", "/settings")
	}
	var u uploadRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		u, err = s.ownUpload(ctx, tx, id)
		return err
	}); err != nil {
		return PartResult{}, err
	}
	if u.State != "open" {
		return PartResult{}, platform.Conflict("upload_closed", "This upload is "+u.State+".")
	}
	if n < 1 || n > u.PartsTotal {
		return PartResult{}, platform.BadRequest("upload_part_size", fmt.Sprintf("Parts are numbered 1 to %d.", u.PartsTotal))
	}
	want := int64(u.ChunkBytes)
	if n == u.PartsTotal && !u.SizeOpen {
		want = u.SizeBytes - int64(u.PartsTotal-1)*int64(u.ChunkBytes)
	}
	h := sha256.New()
	lr := &io.LimitedReader{R: r, N: want + 1}
	sc, _ := platform.ScopeFrom(ctx)
	partKey := objKey(sc.WorkspaceID, "upload-"+id.String(), fmt.Sprintf("part-%05d", n))
	obj, err := st.Put(ctx, partKey, io.TeeReader(lr, h), storage.PutOptions{})
	if err != nil {
		return PartResult{}, storageErr(err)
	}
	// An open-ended upload takes any part up to chunk_bytes here; complete
	// checks that only the last one is short.
	if u.SizeOpen && obj.Size > want || !u.SizeOpen && obj.Size != want {
		_ = st.Delete(context.WithoutCancel(ctx), partKey)
		if u.SizeOpen {
			return PartResult{}, platform.BadRequest("upload_part_size", fmt.Sprintf("Part %d is at most %d bytes; it was %d.", n, want, obj.Size))
		}
		return PartResult{}, platform.BadRequest("upload_part_size", fmt.Sprintf("Part %d must be %d bytes; it was %d.", n, want, obj.Size))
	}
	etag := hex.EncodeToString(h.Sum(nil))[:32]
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		return putUploadPart(ctx, tx, sc.WorkspaceID, id, n, int(obj.Size), etag)
	})
	return PartResult{N: n, ETag: etag}, err
}

func storageErr(err error) error {
	switch {
	case errors.Is(err, storage.ErrNotFound):
		return platform.NotFound()
	case errors.Is(err, storage.ErrNotConfigured):
		return platform.NotConfigured("Media storage", "/settings")
	}
	return platform.Internal(err)
}

// CompleteUpload is POST /uploads/:id/complete: the parts are joined into
// one object; footage becomes a clip in the workspace's upload source and
// queues indexing.
func (s *Service) CompleteUpload(ctx context.Context, id uuid.UUID, wantSHA string) (UploadDone, error) {
	st := s.store()
	if st == nil {
		return UploadDone{}, platform.NotConfigured("Media storage", "/settings")
	}
	var u uploadRow
	var parts []partRow
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if u, err = s.ownUpload(ctx, tx, id); err != nil {
			return err
		}
		parts, err = uploadParts(ctx, tx, id)
		return err
	}); err != nil {
		return UploadDone{}, err
	}
	if u.State == "complete" {
		return UploadDone{Upload: u.Upload}, nil
	}
	if u.State != "open" {
		return UploadDone{}, platform.Conflict("upload_closed", "This upload is "+u.State+".")
	}
	total := u.PartsTotal
	var size int64
	if u.SizeOpen {
		// Open-ended: parts 1..N with no gap, every one but the last full.
		if len(parts) == 0 {
			return UploadDone{}, platform.Conflict("upload_incomplete", "No parts have arrived.")
		}
		for i, p := range parts {
			if p.N != i+1 {
				return UploadDone{}, platform.Conflict("upload_incomplete", fmt.Sprintf("Part %d hasn't arrived.", i+1))
			}
			if i < len(parts)-1 && p.Size != u.ChunkBytes {
				return UploadDone{}, platform.BadRequest("upload_part_size", fmt.Sprintf("Part %d is %d bytes; only the last part may be shorter than %d.", p.N, p.Size, u.ChunkBytes))
			}
			size += int64(p.Size)
		}
		total = len(parts)
	} else if len(parts) != u.PartsTotal {
		return UploadDone{}, platform.Conflict("upload_incomplete", fmt.Sprintf("%d of %d parts have arrived.", len(parts), u.PartsTotal))
	}
	sc, _ := platform.ScopeFrom(ctx)
	readers := []io.Reader{}
	closers := []io.Closer{}
	for n := 1; n <= total; n++ {
		rc, _, err := st.Get(ctx, objKey(sc.WorkspaceID, "upload-"+id.String(), fmt.Sprintf("part-%05d", n)), nil)
		if err != nil {
			for _, c := range closers {
				_ = c.Close()
			}
			return UploadDone{}, storageErr(err)
		}
		readers, closers = append(readers, rc), append(closers, rc)
	}
	h := sha256.New()
	obj, err := st.PutMultipart(ctx, u.Key, io.TeeReader(io.MultiReader(readers...), h), storage.PutOptions{ContentType: u.ContentType})
	for _, c := range closers {
		_ = c.Close()
	}
	if err != nil {
		return UploadDone{}, storageErr(err)
	}
	sum := hex.EncodeToString(h.Sum(nil))
	if wantSHA != "" && !strings.EqualFold(wantSHA, sum) {
		_ = st.Delete(context.WithoutCancel(ctx), u.Key)
		return UploadDone{}, platform.BadRequest("sha256_mismatch", "The joined file's sha256 doesn't match.")
	}
	for n := 1; n <= total; n++ {
		_ = st.Delete(context.WithoutCancel(ctx), objKey(sc.WorkspaceID, "upload-"+id.String(), fmt.Sprintf("part-%05d", n)))
	}
	s.recordStorage(ctx, obj.Size, u.Key)
	var done UploadDone
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		if u.SizeOpen {
			if err := settleUploadSize(ctx, tx, id, size, total); err != nil {
				return err
			}
		}
		if err := completeUploadRow(ctx, tx, id, sum); err != nil {
			return err
		}
		var err error
		if u, err = getUpload(ctx, tx, id); err != nil {
			return err
		}
		done.Upload = u.Upload
		if u.Purpose == "style_source" {
			// The style sources waiting on this upload are ready to train on.
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_style_sources SET state = 'fetched', storage_key = $2
				WHERE upload_id = $1 AND state IN ('waiting', 'uploading')`, id, u.Key); err != nil {
				return err
			}
		}
		if u.Purpose == "footage" {
			clip, err := s.clipFromUpload(ctx, tx, u)
			if err != nil {
				return err
			}
			done.Clip = &clip
		}
		return s.event(ctx, tx, "upload.complete", "upload", id.String(), u.Name+" finished uploading.", map[string]any{"upload_id": id, "purpose": u.Purpose})
	})
	return done, err
}

// recordStorage writes the §6.14 usage row for bytes written (cost unknown).
func (s *Service) recordStorage(ctx context.Context, n int64, key string) {
	if u := usage.From(s.d); u != nil && n > 0 {
		sc, _ := platform.ScopeFrom(ctx)
		_, _ = u.Record(context.WithoutCancel(ctx), platform.UsageEvent{At: s.now(), Kind: platform.UsageStorage, Quantity: float64(n),
			Unit: "bytes", Module: Module, UserID: sc.UserID, ProviderRef: key})
	}
}

var photoExt = map[string]bool{".jpg": true, ".jpeg": true, ".png": true, ".heic": true, ".webp": true}

func mediaOf(name string) string {
	if photoExt[strings.ToLower(path.Ext(name))] {
		return "photo"
	}
	return "video"
}

// clipFromUpload makes the clip for a finished footage upload, in the
// workspace's upload source (created lazily), and queues indexing.
func (s *Service) clipFromUpload(ctx context.Context, tx pgx.Tx, u uploadRow) (Clip, error) {
	sc, _ := platform.ScopeFrom(ctx)
	src, err := ensureUploadSource(ctx, tx, sc.WorkspaceID)
	if err != nil {
		return Clip{}, err
	}
	key := u.Key
	clipID, err := insertClip(ctx, tx, sc.WorkspaceID, newClip{SourceID: src, Media: mediaOf(u.Name), Origin: "upload", StorageKey: &key,
		Filename: u.Name, Path: "Uploads/" + u.Name, Size: u.SizeBytes, Mime: &u.ContentType, SHA256: u.SHA256, Now: s.now()})
	if err != nil {
		return Clip{}, err
	}
	if err := s.queueIndex(ctx, tx, clipID); err != nil {
		return Clip{}, err
	}
	return s.getClip(ctx, tx, clipID)
}

// AbortUpload is DELETE /uploads/:id.
func (s *Service) AbortUpload(ctx context.Context, id uuid.UUID) error {
	var u uploadRow
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if u, err = s.ownUpload(ctx, tx, id); err != nil {
			return err
		}
		if u.State != "open" {
			return platform.Conflict("upload_closed", "This upload is "+u.State+".")
		}
		return setUploadState(ctx, tx, id, "aborted")
	})
	if err == nil {
		s.dropParts(ctx, u)
	}
	return err
}

func (s *Service) dropParts(ctx context.Context, u uploadRow) {
	st := s.store()
	if st == nil {
		return
	}
	sc, _ := platform.ScopeFrom(ctx)
	for n := 1; n <= u.PartsTotal; n++ {
		_ = st.Delete(context.WithoutCancel(ctx), objKey(sc.WorkspaceID, "upload-"+u.ID.String(), fmt.Sprintf("part-%05d", n)))
	}
}

// expireUploads aborts open uploads past their 24 h (the sweep).
func (s *Service) expireUploads(ctx context.Context) (int, error) {
	var gone []uploadRow
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		gone, err = expireUploadRows(ctx, tx, s.now())
		return err
	})
	for _, u := range gone {
		s.dropParts(ctx, u)
	}
	return len(gone), err
}

// completeFor reads a finished upload by this caller (versions, assets).
func (s *Service) completeFor(ctx context.Context, tx pgx.Tx, id uuid.UUID) (uploadRow, error) {
	u, err := getUpload(ctx, tx, id)
	if err != nil {
		return u, platform.Conflict("upload_incomplete", "That upload doesn't exist.")
	}
	if u.State != "complete" {
		return u, platform.Conflict("upload_incomplete", u.Name+" hasn't finished uploading.")
	}
	return u, nil
}

// ---- versions (worker) ----

// CreateVersion is POST /fos-worker/studio/versions: the edit moves to
// review, notes carry over, the thread hears "v{n} is ready to review".
func (s *Service) CreateVersion(ctx context.Context, w Worker, in VersionCreate) (Version, error) {
	if in.Number < 1 || in.DurationS <= 0 || in.DurationS > 86400 || len(in.Segments) > 400 {
		return Version{}, platform.BadRequest("invalid_version", "number is 1 or more, duration_s 0 to 86,400, segments at most 400.")
	}
	sc, _ := platform.ScopeFrom(ctx)
	var v Version
	var edit Edit
	var job Job
	err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if edit, err = lockEdit(ctx, tx, in.EditID); err != nil {
			return err
		}
		if _, ok, err := maybe[Version](ctx, tx, versionSelect+` WHERE edit_id = $1 AND number = $2`, in.EditID, in.Number); err != nil {
			return err
		} else if ok {
			return platform.Conflict("version_exists", fmt.Sprintf("%s already has v%d.", edit.Name, in.Number))
		}
		video, err := s.completeFor(ctx, tx, in.VideoUploadID)
		if err != nil {
			return err
		}
		var poster, preview *string
		if in.PosterUploadID != nil {
			u, err := s.completeFor(ctx, tx, *in.PosterUploadID)
			if err != nil {
				return err
			}
			poster = &u.Key
		}
		if in.PreviewUploadID != nil {
			u, err := s.completeFor(ctx, tx, *in.PreviewUploadID)
			if err != nil {
				return err
			}
			preview = &u.Key
		}
		segs := []Segment{}
		for _, sg := range in.Segments {
			var key *string
			if sg.PosterUploadID != nil {
				if u, err := s.completeFor(ctx, tx, *sg.PosterUploadID); err == nil {
					key = &u.Key
				}
			}
			segs = append(segs, Segment{PosterKey: key, Frames: sg.Frames})
		}
		jobID := in.JobID
		if jobID == nil {
			jobID = w.CurrentJobID
		}
		if jobID != nil {
			if job, err = getJob(ctx, tx, *jobID); err != nil {
				job = Job{}
			}
		}
		if err := insertVersion(ctx, tx, sc.WorkspaceID, in.EditID, in.Number, video.Key, poster, preview, in.DurationS, segmentsJSON(segs), jobID); err != nil {
			return err
		}
		if err := s.moveStage(ctx, tx, edit, "review", "worker"); err != nil {
			return err
		}
		if err := s.event(ctx, tx, "version.created", "edit", in.EditID.String(), fmt.Sprintf("%s v%d is ready to review.", edit.Name, in.Number),
			map[string]any{"edit_id": in.EditID, "version": in.Number}); err != nil {
			return err
		}
		// W09-62: the phone's notifier (W14) hears once per version that a
		// video is waiting for review. A version number is unique per edit,
		// so this path runs once for each.
		if edit.Kind == "video" {
			if err := s.event(ctx, tx, "edit.review_ready", "edit", in.EditID.String(), fmt.Sprintf("%s v%d is waiting for your review.", edit.Name, in.Number),
				map[string]any{"edit_id": in.EditID, "version": in.Number, "owner_user_id": edit.OwnerUserID, "handoff_user_id": edit.HandoffUserID}); err != nil {
				return err
			}
		}
		v, err = s.version(ctx, tx, in.EditID, in.Number)
		return err
	})
	if err == nil && job.ThreadID != nil {
		s.versionNotice(ctx, job, edit, in.Number)
	}
	return v, err
}

// ---- handlers ----

func (s *Service) hUploadOpen(c *gin.Context) {
	in, ok := body[UploadCreate](c)
	if !ok {
		return
	}
	v, err := s.OpenUpload(ctxOf(c), in, false)
	out(c, 201, v, err)
}

func (s *Service) wUploadOpen(c *gin.Context) {
	in, ok := body[UploadCreate](c)
	if !ok {
		return
	}
	v, err := s.OpenUpload(ctxOf(c), in, true)
	out(c, 201, v, err)
}

func (s *Service) hUploadPart(c *gin.Context) {
	id, _ := pid(c, "id")
	n, ok := parseIntParam(c, "n")
	if !ok {
		return
	}
	v, err := s.PutPart(ctxOf(c), id, n, c.Request.Body)
	out(c, 200, v, err)
}

func (s *Service) hUploadComplete(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[CompleteBody](c)
	if !ok {
		return
	}
	v, err := s.CompleteUpload(ctxOf(c), id, in.SHA256)
	out(c, 200, v, err)
}

func (s *Service) hUploadAbort(c *gin.Context) {
	id, _ := pid(c, "id")
	out(c, http.StatusNoContent, nil, s.AbortUpload(ctxOf(c), id))
}

func (s *Service) wVersion(c *gin.Context) {
	in, ok := body[VersionCreate](c)
	if !ok {
		return
	}
	v, err := s.CreateVersion(ctxOf(c), workerOf(c), in)
	out(c, 201, v, err)
}

// readAllLimited reads a small request body (tests and fixtures).
func readAllLimited(r io.Reader, n int64) []byte {
	var b bytes.Buffer
	_, _ = io.Copy(&b, io.LimitReader(r, n))
	return b.Bytes()
}

var _ = time.Second
