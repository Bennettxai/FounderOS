package studio

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/rhl/businessos-backend/internal/founderos/compute"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
	"github.com/rhl/businessos-backend/internal/founderos/storage"
)

// ---- the release bundle (§6.17) ----

// bundlePath is the built bundle for the release, if it exists.
func (s *Service) bundlePath(ctx context.Context) (string, os.FileInfo, error) {
	if !s.pipelineConfigured(ctx) {
		return "", nil, platform.NotConfigured("The render pipeline", "/connections#glassjaw")
	}
	p := filepath.Join(s.env.BundleDir, s.env.Release()+".tgz")
	fi, err := os.Stat(p)
	if err != nil {
		return "", nil, &platform.Error{Status: 503, Code: "not_configured", Message: "The release bundle isn't built yet (" + s.env.Release() + ").", Setup: "/connections#glassjaw"}
	}
	return p, fi, nil
}

// bundleURL copies the bundle into the workspace's storage once and signs it.
func (s *Service) bundleURL(ctx context.Context) (Bundle, error) {
	p, fi, err := s.bundlePath(ctx)
	if err != nil {
		return Bundle{}, err
	}
	st := s.store()
	if st == nil {
		return Bundle{}, platform.NotConfigured("Media storage", "/settings")
	}
	ws, _ := ScopeWS(ctx)
	// A storage id is [A-Za-z0-9_-]; the release has dots ("974cc95-0.1.0").
	key := objKey(ws, "bundle-"+strings.ReplaceAll(s.env.Release(), ".", "_"), s.env.Release()+".tgz")
	if o, err := st.Stat(ctx, key); err != nil || o.Size != fi.Size() {
		f, err := os.Open(p)
		if err != nil {
			return Bundle{}, platform.Internal(err)
		}
		defer f.Close()
		if _, err := st.PutMultipart(ctx, key, f, storage.PutOptions{ContentType: "application/gzip"}); err != nil {
			return Bundle{}, storageErr(err)
		}
	}
	u := s.sign(&key)
	if u == nil {
		return Bundle{}, platform.NotConfigured("Media links", "/settings")
	}
	return Bundle{Version: s.env.Release(), BuiltAt: fi.ModTime().UTC(), URL: *u}, nil
}

func (s *Service) hBundle(c *gin.Context) {
	v, err := s.bundleURL(ctxOf(c))
	out(c, 200, v, err)
}

func (s *Service) wBundle(c *gin.Context) {
	v, err := s.bundleURL(ctxOf(c))
	if err != nil {
		platform.Fail(c, err)
		return
	}
	c.Redirect(http.StatusFound, v.URL)
}

// ---- cloud provisioning (fos-studio-provision, §6.11) ----

func (s *Service) cloudReady(ctx context.Context) error {
	c := compute.From(s.d)
	if c == nil || c.Source(ctx).State == compute.SourceNotSetUp {
		return platform.NotConfigured("MIOSA", compute.SetupHref)
	}
	if !s.pipelineConfigured(ctx) {
		return platform.NotConfigured("The render pipeline", "/connections#glassjaw")
	}
	if s.env.WorkerPublicURL == "" {
		return &platform.Error{Status: 503, Code: "not_configured", Message: "Cloud workers need an address they can reach FounderOS on.", Setup: "/connections#glassjaw"}
	}
	return nil
}

// sizeRate is a known rate for a size from a worker of that size.
func (s *Service) sizeRate(ctx context.Context, size string) *float64 {
	var r *float64
	_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		ws, err := s.workers(ctx, tx)
		for _, w := range ws {
			if w.Kind == "cloud" && deref(w.Size) == size && w.CentsPerHour != nil {
				r = w.CentsPerHour
			}
		}
		return err
	})
	return r
}

// AddCloudWorkers is POST /workers/cloud (spend: 412 with n × size ≈ $x/h).
func (s *Service) AddCloudWorkers(ctx context.Context, in CloudWorkersCreate) (CloudWorkersResult, error) {
	out := CloudWorkersResult{Made: []Worker{}}
	if err := s.cloudReady(ctx); err != nil {
		return out, err
	}
	if in.Count == 0 {
		in.Count = 1
	}
	if in.Count < 1 || in.Count > 20 {
		return out, platform.BadRequest("invalid_count", "Add 1 to 20 cloud workers.")
	}
	idle := 15
	size := in.Size
	var presetID *string
	if in.PresetID != "" {
		if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			p, err := s.presetFor(ctx, tx, in.PresetID)
			size, idle, presetID = p.Size, p.IdleStopMin, &p.ID
			return err
		}); err != nil {
			return out, err
		}
	}
	if !sizes[size] {
		return out, platform.BadRequest("invalid_size", "Pick a preset or a size (xs, small, medium, large, xl).")
	}
	if in.IdleStopMin != nil {
		idle = *in.IdleStopMin
	}
	if idle < 5 || idle > 240 {
		return out, platform.BadRequest("invalid_idle_stop_min", "Idle minutes are 5 to 240.")
	}
	rate := s.sizeRate(ctx, size)
	stmt := fmt.Sprintf("%d × %s: the rate shows once one reports it. It bills by the hour while running.", in.Count, size)
	var est *float64
	if rate != nil {
		e := *rate * float64(in.Count)
		est = &e
		stmt = fmt.Sprintf("%d × %s ≈ $%.2f/h while running", in.Count, size, e/100)
	}
	a := actorFrom(ctx)
	resv, err := s.reserve(ctx, platform.SpendScope{Kind: platform.UsageCompute, Module: Module, UserID: a.UserID}, est, stmt, in.Confirm, "studio.cloud_workers")
	if err != nil {
		return out, err
	}
	defer func() { _ = s.d.Spend.Settle(context.WithoutCancel(ctx), resv, nil, nil) }()
	ws, _ := ScopeWS(ctx)
	c := compute.From(s.d)
	act := compute.Actor{Kind: platform.ActorUser, ID: a.UserID, Role: a.Role, Module: Module}
	for i := 0; i < in.Count; i++ {
		name := strings.TrimSpace(in.Name)
		if name == "" {
			name = "Studio worker"
		}
		if in.Count > 1 || in.Name == "" {
			name = fmt.Sprintf("%s %d", name, i+1)
		}
		comp, err := c.CreateSandbox(ctx, act, compute.SandboxSpec{Name: clip(name, 60), Size: size, Role: compute.RoleStudioWorker, Assign: compute.AssignStudio,
			IdleStopMin: idle * 2, TTLSec: compute.TTLMaxSec, IdempotencyKey: fmt.Sprintf("fos-studio-cloud-%s-%d", uuid.NewString()[:8], i), Confirm: compute.Confirm{Approved: true}})
		if err != nil {
			out.Failed = &ErrorDetail{Error: platform.AsError(err).Message}
			break
		}
		var w Worker
		err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			id, err := insertWorker(ctx, tx, ws, comp.ID, "cloud", false, idle, &size, presetID, a.ref())
			if err != nil {
				return err
			}
			if err := setWorkerSetup(ctx, tx, id, 1, nil); err != nil {
				return err
			}
			wr, err := s.loadWorker(ctx, tx, id)
			w = wr.Worker
			return err
		})
		if err != nil {
			out.Failed = &ErrorDetail{Error: platform.AsError(err).Message}
			break
		}
		out.Made = append(out.Made, w)
		if s.ProvisionSync {
			s.provision(ctx, w)
		} else {
			go s.provision(platform.JobScope(context.WithoutCancel(ctx), ws, "fos-studio-provision"), w)
		}
	}
	return out, nil
}

// provision uploads the bundle in 6 MB pieces, writes the secrets file
// (mode 600; the machine token never leaves Go) and boots the box,
// reporting the 7 setup steps as they pass.
func (s *Service) provision(ctx context.Context, w Worker) {
	step := func(n int, log string) {
		_ = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
			var l *string
			if log != "" {
				l = &log
			}
			if err := setWorkerSetup(ctx, tx, w.ID, n, l); err != nil {
				return err
			}
			return s.event(ctx, tx, "worker.state", "worker", w.ID.String(), fmt.Sprintf("%s setup step %d of 7.", w.Name, n), map[string]any{"worker_id": w.ID, "setup_step": n})
		})
	}
	fail := func(err error) {
		step(0, "Setup failed: "+platform.AsError(err).Message)
	}
	c := compute.From(s.d)
	sys := compute.SystemActor("fos-studio-provision")
	sys.Module = Module
	files := c.Files(sys, w.ComputerID)
	if p, _, err := s.bundlePath(ctx); err == nil {
		if err := s.writeBundle(ctx, files, p); err != nil {
			fail(err)
			return
		}
	}
	step(2, "")
	if err := s.boot(ctx, workerRow{Worker: w}); err != nil {
		fail(err)
		return
	}
	step(3, "")
	step(4, "")
	if s.env.TSAuthKey != "" {
		step(5, "")
	}
	step(6, "")
	step(7, "")
}

// writeBundle writes the bundle as /workspace/fos-bundle.NNN, 6 MB each
// (one MIOSA write carries at most 8 MB of base64).
func (s *Service) writeBundle(ctx context.Context, files compute.Files, path string) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	buf := make([]byte, BundlePiece)
	for i := 0; ; i++ {
		n, rerr := io.ReadFull(f, buf)
		if n > 0 {
			if _, err := files.Put(ctx, fmt.Sprintf("/workspace/fos-bundle.%03d", i), bytes.NewReader(append([]byte(nil), buf[:n]...))); err != nil {
				return err
			}
		}
		if rerr == io.EOF || rerr == io.ErrUnexpectedEOF {
			return nil
		}
		if rerr != nil {
			return rerr
		}
	}
}

// bootCommand joins the numbered bundle pieces (fos-bundle.000, .001, ...;
// never the joined fos-bundle.tgz, which a reboot finds beside them) and
// unpacks them into fos/, then runs fos/boot.sh. With no pieces it runs the
// already unpacked fos/ as it is.
func bootCommand(root string) string {
	pieces := root + "/fos-bundle.[0-9][0-9][0-9]"
	return "chmod 600 " + root + "/.fos/secrets.env; " +
		"if ls " + pieces + " >/dev/null 2>&1; then cat " + pieces + " > " + root + "/fos-bundle.tgz && " +
		"mkdir -p " + root + "/fos && tar -xzf " + root + "/fos-bundle.tgz -C " + root + "/fos; fi; " +
		"[ -x " + root + "/fos/boot.sh ] && " + root + "/fos/boot.sh || true"
}

// boot writes /workspace/.fos/secrets.env and runs the idempotent boot.
func (s *Service) boot(ctx context.Context, w workerRow) error {
	c := compute.From(s.d)
	if c == nil {
		return platform.NotConfigured("FounderOS Compute", compute.SetupHref)
	}
	tok, err := c.MintWorkerToken(ctx, w.ComputerID)
	if err != nil {
		return err
	}
	var env strings.Builder
	fmt.Fprintf(&env, "FOS_API_URL=%s\nFOS_WORKER_TOKEN=%s\nFOS_RELEASE=%s\n", s.env.WorkerPublicURL, tok, s.env.Release())
	if s.env.ClaudeToken != "" {
		fmt.Fprintf(&env, "CLAUDE_CODE_OAUTH_TOKEN=%s\n", s.env.ClaudeToken)
	}
	if s.env.TSAuthKey != "" {
		fmt.Fprintf(&env, "TS_AUTHKEY=%s\n", s.env.TSAuthKey)
	}
	sys := compute.SystemActor("fos-studio-boot")
	sys.Module = Module
	if _, err := c.Files(sys, w.ComputerID).Put(ctx, "/workspace/.fos/secrets.env", strings.NewReader(env.String())); err != nil {
		return err
	}
	res, err := c.Exec(ctx, sys, w.ComputerID, bootCommand("/workspace"), 120)
	if err != nil {
		return err
	}
	if res.ExitCode != 0 {
		return fmt.Errorf("boot exited %d: %s", res.ExitCode, clip(res.Stderr, 400))
	}
	return nil
}

// ResizeWorker is POST /workers/:id/resize (and /preset): spend at the new
// rate × 1 h; a recreated box gets a new id and the profile follows it.
func (s *Service) ResizeWorker(ctx context.Context, id uuid.UUID, in ResizeBody) (ResizeResult, error) {
	var w workerRow
	idle := 0
	size := in.Size
	var preset *string
	if err := s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		var err error
		if w, err = s.loadWorker(ctx, tx, id); err != nil {
			return err
		}
		if in.PresetID != "" {
			p, err := s.presetFor(ctx, tx, in.PresetID)
			if err != nil {
				return err
			}
			size, idle, preset = p.Size, p.IdleStopMin, &p.ID
		}
		return nil
	}); err != nil {
		return ResizeResult{}, err
	}
	if w.Kind != "cloud" {
		return ResizeResult{}, platform.Conflict("wrong_kind", "A Mac can't be resized.")
	}
	if !sizes[size] {
		return ResizeResult{}, platform.BadRequest("invalid_size", "size is xs, small, medium, large or xl.")
	}
	if w.CurrentJobID != nil {
		return ResizeResult{}, platform.Conflict("worker_busy", w.Name+" is running a job. Resize it when it's idle.")
	}
	rate := s.sizeRate(ctx, size)
	stmt := fmt.Sprintf("Resizes %s to %s. Rate not given yet; it bills by the hour while running.", w.Name, size)
	if rate != nil {
		stmt = fmt.Sprintf("Resizes %s to %s: about $%.2f/h while running.", w.Name, size, *rate/100)
	}
	a := actorFrom(ctx)
	resv, err := s.reserve(ctx, platform.SpendScope{Kind: platform.UsageCompute, Module: Module, ComputerID: &w.ComputerID, UserID: a.UserID}, rate, stmt, in.Confirm, "studio.resize")
	if err != nil {
		return ResizeResult{}, err
	}
	defer func() { _ = s.d.Spend.Settle(context.WithoutCancel(ctx), resv, nil, nil) }()
	c := compute.From(s.d)
	res, err := c.Do(ctx, compute.Actor{Kind: platform.ActorUser, ID: a.UserID, Role: a.Role, Module: Module}, w.ComputerID, compute.ActResize,
		compute.ActionParams{Size: size, AllowRecreate: true}, compute.Confirm{Approved: true}, fmt.Sprintf("fos-studio-resize-%s-%s-%d", id, size, s.now().Unix()))
	if err != nil {
		return ResizeResult{}, err
	}
	out := ResizeResult{}
	err = s.tx(ctx, func(ctx context.Context, tx pgx.Tx) error {
		newID := res.Computer.ID
		if res.Computer.SupersededBy != nil {
			newID = *res.Computer.SupersededBy
		}
		out.Restarted = newID != w.ComputerID
		if err := setWorkerComputer(ctx, tx, id, newID, &size); err != nil {
			return err
		}
		if preset != nil {
			if _, err := tx.Exec(ctx, `UPDATE fos_studio_workers SET preset_id = $2, idle_stop_min = $3 WHERE id = $1`, id, *preset, idle); err != nil {
				return err
			}
		}
		nw, err := s.loadWorker(ctx, tx, id)
		out.Worker, out.CentsPerHour = nw.Worker, nw.CentsPerHour
		if err != nil {
			return err
		}
		return s.event(ctx, tx, "worker.state", "worker", id.String(), w.Name+" was resized to "+size+".", map[string]any{"worker_id": id, "size": size, "restarted": out.Restarted})
	})
	return out, err
}

// ---- handlers ----

func (s *Service) hCloudWorkers(c *gin.Context) {
	in, ok := body[CloudWorkersCreate](c)
	if !ok {
		return
	}
	v, err := s.AddCloudWorkers(ctxOf(c), in)
	out(c, 201, v, err)
}

func (s *Service) hWorkerResize(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ResizeBody](c)
	if !ok {
		return
	}
	in.PresetID = ""
	v, err := s.ResizeWorker(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hWorkerPreset(c *gin.Context) {
	id, _ := pid(c, "id")
	in, ok := body[ResizeBody](c)
	if !ok {
		return
	}
	if in.PresetID == "" {
		platform.Fail(c, platform.BadRequest("preset_required", "Name a preset."))
		return
	}
	v, err := s.ResizeWorker(ctxOf(c), id, in)
	out(c, 200, v, err)
}

func (s *Service) hWorkerDelete(c *gin.Context) {
	id, _ := pid(c, "id")
	var w workerRow
	if err := s.tx(ctxOf(c), func(ctx context.Context, tx pgx.Tx) error {
		var err error
		w, err = s.loadWorker(ctx, tx, id)
		return err
	}); err != nil {
		platform.Fail(c, err)
		return
	}
	loss := "Removes " + w.Name + "'s Studio profile only. Revoke its token in Compute."
	if w.Kind == "cloud" {
		loss = "Destroys " + w.Name + " and its disk."
	}
	ap, err := s.d.Approvals.Request(ctxOf(c), platform.ApprovalRequest{Kind: kindWorkerDelete, SubjectKind: "worker", SubjectID: id.String(),
		Summary: "Delete the worker " + w.Name, Statement: loss, Payload: map[string]any{"worker_id": id}, Href: "/studio/queue"})
	out(c, 202, Approval202{ApprovalID: ap.ID}, err)
}

var _ = time.Second
