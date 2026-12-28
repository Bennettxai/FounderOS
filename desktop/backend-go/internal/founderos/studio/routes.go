package studio

import (
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/rhl/businessos-backend/internal/founderos/platform"
)

// qp is one documented query parameter.
type qp struct {
	Name, Type, Desc string
	Enum             []string
}

// sse is one documented stream event.
type sse struct {
	Event string
	Data  any
}

// route is one Studio route: its gate, its contract and its handler. The
// table drives Register and the contract generator (contract_test.go), so
// the two can't drift.
type route struct {
	M, P   string
	Act    string // §5.2 policy action (session routes): the minimum role
	Class  platform.ActionClass
	Idem   bool
	Worker bool
	Sum    string
	Desc   string
	Query  []qp
	Body   any
	Resp   any
	Status int // the success status (default 200)
	Errs   []int
	SSE    []sse
	Raw    string            // a non-JSON success body (text/csv, a redirect)
	Has    map[string]string // path param -> table: a 404 before the handler when the row isn't visible
	Fresh  bool              // W01-SEC-06e: an export, so a fresh sign-in (FreshAuth)
	H      func(*gin.Context)
}

const (
	read    = platform.ClassRead
	write   = platform.ClassWrite
	spend   = platform.ClassSpend
	send    = platform.ClassSend
	destroy = platform.ClassDestroy
)

func has(kv ...string) map[string]string {
	m := map[string]string{}
	for i := 0; i+1 < len(kv); i += 2 {
		m[kv[i]] = kv[i+1]
	}
	return m
}

// Routes is the full Studio route table (§5.3, §5.4, §5.5).
func (s *Service) Routes() []route {
	edit := has("id", "fos_studio_edits")
	return []route{
		// ---- chat ----
		{M: "GET", P: "/brief", Act: "chat", Class: read, Sum: "The Needs-you brief", Desc: "Computed from live data with no model call (§3.7). An empty lines list means \"Nothing needs you right now\".", Resp: Brief{}, H: s.hBrief},
		{M: "GET", P: "/status", Act: "settings.view", Class: read, Sum: "Studio's dependencies, the fresh-install checklist and the footage level per source", Resp: StatusView{}, H: s.hStatus},
		{M: "GET", P: "/threads", Act: "chat", Class: read, Sum: "The caller's Studio threads", Query: []qp{{Name: "q", Type: "string"}, {Name: "about", Type: "string", Desc: "<kind>:<id>"}, {Name: "archived", Type: "boolean"}, {Name: "cursor", Type: "string"}, {Name: "limit", Type: "integer"}}, Resp: List[ThreadRow]{}, H: s.hThreads},
		{M: "POST", P: "/threads", Act: "chat", Class: write, Idem: true, Sum: "Start a Studio thread (an M05 direct thread with context_key studio:t:<uuid>)", Body: ThreadCreate{}, Resp: ThreadCreated{}, Status: 201, Errs: []int{503}, H: s.hThreadCreate},
		{M: "PUT", P: "/threads/:id/subject", Act: "chat", Class: write, Sum: "Pin or clear the thread's subject (posts a one-line system note)", Body: SubjectBody{}, Resp: SubjectResult{}, Has: has("id", "fos_studio_threads"), H: s.hSubject},
		{M: "GET", P: "/threads/:id/player", Act: "chat", Class: read, Sum: "The docked player to restore on reload (null when nothing is docked or the edit is gone)", Resp: ThreadPlayer{}, Has: has("id", "fos_studio_threads"), H: s.hPlayerGet},
		{M: "PUT", P: "/threads/:id/player", Act: "chat", Class: write, Sum: "Save the inline player (edit, version, at_ms, and the message it plays under)", Body: PlayerBody{}, Status: 204, Has: has("id", "fos_studio_threads"), H: s.hPlayer},
		{M: "PUT", P: "/threads/:id/read", Act: "chat", Class: write, Sum: "Mark the thread read up to seq", Body: ReadBody{}, Status: 204, Has: has("id", "fos_studio_threads"), H: s.hRead},
		{M: "GET", P: "/refs", Act: "chat", Class: read, Sum: "Live state of up to 50 refs for cards", Query: []qp{{Name: "refs", Type: "string", Desc: "<kind>:<id>,… (at most 50)"}}, Resp: List[RefState]{}, H: s.hRefs},
		{M: "GET", P: "/mentions", Act: "chat", Class: read, Sum: "The @ picker: recent and Review-stage edits first", Query: []qp{{Name: "q", Type: "string"}, {Name: "kinds", Type: "string", Desc: "edit,shoot,style,shot"}}, Resp: List[Mention]{}, H: s.hMentions},
		{M: "POST", P: "/actions", Act: "chat", Class: write, Idem: true, Sum: "The user's own Studio action (a card button, a write command, Note mode or Watch)", Desc: "Runs the tool's service method directly with a receipt. A gated class writes its approval as decided by the user (SPEC §6.10). 412 confirm_required carries the cost or loss line.", Body: ActionBody{}, Resp: ActionResult{}, Status: 201, Errs: []int{400, 409, 412}, H: s.hAction},
		{M: "POST", P: "/actions/:id/undo", Act: "chat", Class: write, Sum: "Undo a T1 action within 10 minutes", Resp: ActionResult{}, Status: 201, Errs: []int{409}, Has: has("id", "fos_studio_actions"), H: s.hUndo},
		{M: "GET", P: "/actions", Act: "chat", Class: read, Sum: "Studio action audit rows", Query: []qp{{Name: "thread_id", Type: "string"}, {Name: "tool", Type: "string"}, {Name: "since", Type: "string"}, {Name: "cursor", Type: "string"}, {Name: "limit", Type: "integer"}}, Resp: List[Action]{}, H: s.hActions},
		{M: "GET", P: "/turns", Act: "settings.admin", Class: read, Sum: "The Studio agent's turn log", Query: []qp{{Name: "thread_id", Type: "string"}, {Name: "since", Type: "string"}, {Name: "cursor", Type: "string"}, {Name: "limit", Type: "integer"}}, Resp: List[TurnRow]{}, H: s.hTurns},

		// ---- footage ----
		{M: "GET", P: "/sources", Act: "footage", Class: read, Sum: "Footage sources", Resp: List[Source]{}, H: s.hSources},
		{M: "POST", P: "/sources", Act: "workers.admin", Class: write, Idem: true, Sum: "Add a Drive folder or the dump folder", Body: SourceCreate{}, Resp: Source{}, Status: 201, Errs: []int{409, 503}, H: s.hSourceCreate},
		{M: "POST", P: "/sources/:id/scan", Act: "footage", Class: write, Sum: "Scan a source now", Resp: ScanStarted{}, Status: 202, Errs: []int{503}, Has: has("id", "fos_studio_sources"), H: s.hScan},
		{M: "DELETE", P: "/sources/:id", Act: "workers.admin", Class: destroy, Sum: "Remove a source (approval; the loss names the clip count)", Resp: Approval202{}, Status: 202, Has: has("id", "fos_studio_sources"), H: s.hSourceDelete},
		{M: "GET", P: "/footage/search", Act: "footage", Class: read, Sum: "Search shots (facets exact, free text FTS, OE fused by RRF when semantic=1)", Query: footageQuery(), Resp: ShotSearch{}, H: s.hFootageSearch},
		{M: "GET", P: "/footage/shots/:id", Act: "footage", Class: read, Sum: "One shot with keyframes, clip, tags, transcript and neighbours", Resp: ShotDetail{}, Has: has("id", "fos_studio_shots"), H: s.hShot},
		{M: "GET", P: "/footage/status", Act: "footage", Class: read, Sum: "Ingest stats and the level per source", Resp: FootageStatus{}, H: s.hFootageStatus},
		{M: "GET", P: "/photos/search", Act: "footage", Class: read, Sum: "Search photos", Query: []qp{{Name: "q", Type: "string"}, {Name: "time_of_day", Type: "string"}, {Name: "setting", Type: "string"}, {Name: "shoot_id", Type: "string"}, {Name: "from", Type: "string"}, {Name: "to", Type: "string"}, {Name: "limit", Type: "integer"}, {Name: "cursor", Type: "string"}}, Resp: PhotoSearch{}, H: s.hPhotoSearch},
		{M: "GET", P: "/photos/:id", Act: "footage", Class: read, Sum: "One photo", Resp: PhotoDetail{}, Has: has("id", "fos_studio_photos"), H: s.hPhoto},
		{M: "PATCH", P: "/clips/:id", Act: "footage", Class: write, Sum: "Ignore or restore a clip", Body: ClipPatch{}, Resp: Clip{}, Has: has("id", "fos_studio_clips"), H: s.hClipPatch},
		{M: "GET", P: "/dump", Act: "footage", Class: read, Sum: "The dump folder: files waiting, stable, and plans", Query: []qp{{Name: "source_id", Type: "string"}}, Resp: DumpView{}, H: s.hDump},
		{M: "POST", P: "/dump/plans", Act: "footage", Class: write, Idem: true, Sum: "Build an organize plan from stable files", Body: PlanCreate{}, Resp: DumpPlan{}, Status: 201, Errs: []int{409}, H: s.hPlanCreate},
		{M: "PATCH", P: "/dump/plans/:id", Act: "footage", Class: write, Sum: "Retarget, ignore, merge or split a group", Body: PlanEdit{}, Resp: DumpPlan{}, Errs: []int{409}, Has: has("id", "fos_studio_dump_plans"), H: s.hPlanEdit},
		{M: "POST", P: "/dump/plans/:id/apply", Act: "footage", Class: write, Sum: "Apply the plan: create shoots in Postgres (Drive files are never moved)", Resp: DumpPlan{}, Errs: []int{409}, Has: has("id", "fos_studio_dump_plans"), H: s.hPlanApply},
		{M: "POST", P: "/dump/plans/:id/undo", Act: "footage", Class: write, Sum: "Undo an applied plan within 24 h", Resp: DumpPlan{}, Errs: []int{409}, Has: has("id", "fos_studio_dump_plans"), H: s.hPlanUndo},
		{M: "DELETE", P: "/dump/plans/:id", Act: "footage", Class: write, Sum: "Discard a proposed plan", Resp: DumpPlan{}, Errs: []int{409}, Has: has("id", "fos_studio_dump_plans"), H: s.hPlanDiscard},
		{M: "GET", P: "/shoots", Act: "watch.view", Class: read, Sum: "Shoots (a member sees those passed to them)", Query: []qp{{Name: "state", Type: "string", Enum: []string{"raw", "all"}}, {Name: "q", Type: "string"}, {Name: "limit", Type: "integer"}, {Name: "cursor", Type: "string"}}, Resp: List[Shoot]{}, H: s.hShoots},
		{M: "GET", P: "/shoots/:id", Act: "watch.view", Class: read, Sum: "A shoot with its clips", Resp: Shoot{}, Has: has("id", "fos_studio_shoots"), H: s.hShoot},
		{M: "PATCH", P: "/shoots/:id", Act: "footage", Class: write, Sum: "Edit a shoot", Body: ShootPatch{}, Resp: Shoot{}, Has: has("id", "fos_studio_shoots"), H: s.hShootPatch},
		{M: "POST", P: "/shoots/:id/pass", Act: "edit.review", Class: write, Sum: "Pass a shoot to a member (or take it back with null)", Body: PassBody{}, Resp: Shoot{}, Has: has("id", "fos_studio_shoots"), H: s.hShootPass},
		{M: "POST", P: "/shoots/:id/clips", Act: "footage", Class: write, Sum: "Assign dump files to this shoot", Body: AssignClips{}, Resp: AssignResult{}, Errs: []int{409}, Has: has("id", "fos_studio_shoots"), H: s.hShootClips},
		{M: "POST", P: "/uploads", Act: "footage", Class: write, Idem: true, Sum: "Open a chunked upload (50 MB parts)", Body: UploadCreate{}, Resp: UploadOpened{}, Status: 201, Errs: []int{400}, H: s.hUploadOpen},
		{M: "PUT", P: "/uploads/:id/parts/:n", Act: "footage", Class: write, Sum: "Upload one part (raw bytes; exactly chunk_bytes except the last)", Resp: PartResult{}, Errs: []int{400, 409}, Has: has("id", "fos_studio_uploads"), H: s.hUploadPart},
		{M: "POST", P: "/uploads/:id/complete", Act: "footage", Class: write, Sum: "Complete an upload (footage makes a clip and queues indexing)", Body: CompleteBody{}, Resp: UploadDone{}, Errs: []int{409}, Has: has("id", "fos_studio_uploads"), H: s.hUploadComplete},
		{M: "DELETE", P: "/uploads/:id", Act: "footage", Class: write, Sum: "Abort an upload", Status: 204, Has: has("id", "fos_studio_uploads"), H: s.hUploadAbort},

		// ---- edits and review ----
		{M: "GET", P: "/edits/search", Act: "watch.view", Class: read, Sum: "Search edits (raw gives shoots without an edit)", Query: editSearchQuery(), Resp: List[EditSearchItem]{}, H: s.hEditSearch},
		{M: "POST", P: "/edits/begin", Act: "edit.begin", Class: spend, Idem: true, Sum: "Begin an edit from 1 to 12 shoots", Desc: "On a cloud worker this is spend: 412 confirm_required with the cost line, then resend with confirm: true. On a Mac it is a write with no reservation.", Body: BeginEdit{}, Resp: BeginResult{}, Status: 201, Errs: []int{400, 409, 412}, H: s.hBegin},
		{M: "GET", P: "/edits/:id", Act: "watch.view", Class: read, Sum: "An edit with versions, notes, handoff, posts, jobs, the post run and chats", Query: []qp{{Name: "v", Type: "integer"}}, Resp: EditDetail{}, Has: edit, H: s.hEdit},
		{M: "PATCH", P: "/edits/:id", Act: "edit.rename", Class: write, Sum: "Rename, pillar, set aside, due date", Body: EditPatch{}, Resp: Edit{}, Errs: []int{409}, Has: edit, H: s.hEditPatch},
		{M: "GET", P: "/edits/:id/files", Act: "watch.view", Class: read, Sum: "Versions and raw clips with signed URLs", Resp: FilesView{}, Has: edit, H: s.hFiles},
		{M: "GET", P: "/edits/:id/compare", Act: "watch.view", Class: read, Sum: "Two versions and the notes resolved between them", Query: []qp{{Name: "a", Type: "integer"}, {Name: "b", Type: "integer"}}, Resp: CompareView{}, Has: edit, H: s.hCompare},
		{M: "POST", P: "/edits/:id/rerender", Act: "edit.rerender", Class: spend, Idem: true, Sum: "Re-render the latest version", Body: RerenderBody{}, Resp: JobCreated{}, Status: 201, Errs: []int{409, 412}, Has: edit, H: s.hRerender},
		{M: "POST", P: "/edits/:id/approve", Act: "edit.review", Class: write, Sum: "Approve the latest version", Body: VersionBody{}, Resp: Edit{}, Errs: []int{409}, Has: edit, H: s.hApprove},
		{M: "POST", P: "/edits/:id/unapprove", Act: "edit.review", Class: write, Sum: "Back to Review", Resp: Edit{}, Errs: []int{409}, Has: edit, H: s.hUnapprove},
		{M: "POST", P: "/edits/:id/seen", Act: "watch.view", Class: write, Sum: "Mark a version seen", Body: VersionBody{}, Status: 204, Has: edit, H: s.hSeen},
		{M: "POST", P: "/edits/:id/posts", Act: "posts.write", Class: write, Idem: true, Sum: "Mark posted by hand (moves the edit to posted)", Body: MarkPosted{}, Resp: Post{}, Status: 201, Errs: []int{400, 409}, Has: edit, H: s.hMarkPosted},
		{M: "PATCH", P: "/posts/:id", Act: "posts.write", Class: write, Sum: "Type views, fix the URL or CTA", Body: PostPatch{}, Resp: Post{}, Has: has("id", "fos_studio_posts"), H: s.hPostPatch},
		{M: "POST", P: "/edits/:id/notes", Act: "note.write", Class: write, Idem: true, Sum: "Add a note (open, saved at once)", Body: NoteInput{}, Resp: Note{}, Status: 201, Errs: []int{409}, Has: edit, H: s.hNoteAdd},
		{M: "PATCH", P: "/notes/:id", Act: "note.write", Class: write, Sum: "Edit an open note", Body: NotePatch{}, Resp: Note{}, Errs: []int{409}, Has: has("id", "fos_studio_notes"), H: s.hNotePatch},
		{M: "DELETE", P: "/notes/:id", Act: "note.write", Class: write, Sum: "Delete an open note", Status: 204, Errs: []int{409}, Has: has("id", "fos_studio_notes"), H: s.hNoteDelete},
		{M: "POST", P: "/notes/:id/resolve", Act: "edit.review", Class: write, Sum: "Resolve a note", Resp: Note{}, Errs: []int{409}, Has: has("id", "fos_studio_notes"), H: s.hNoteResolve},
		{M: "POST", P: "/notes/:id/reopen", Act: "edit.review", Class: write, Sum: "Reopen a note", Resp: Note{}, Errs: []int{409}, Has: has("id", "fos_studio_notes"), H: s.hNoteReopen},
		{M: "POST", P: "/edits/:id/revisions", Act: "revision.request", Class: spend, Idem: true, Sum: "Request a revision (open notes become sent; one revise job)", Body: RevisionRequest{}, Resp: RevisionResult{}, Status: 201, Errs: []int{409, 412}, Has: edit, H: s.hRevise},
		{M: "GET", P: "/edits/:id/timeline", Act: "watch.view", Class: read, Sum: "Handoffs, versions, jobs, notes and actions in time order", Resp: Timeline{}, Has: edit, H: s.hTimeline},

		// ---- queue, jobs and workers ----
		{M: "GET", P: "/queue", Act: "queue.view", Class: read, Sum: "The queue (a member sees their own jobs)", Resp: QueueView{}, H: s.hQueue},
		{M: "PATCH", P: "/queue", Act: "queue.manage", Class: write, Sum: "Reorder queued jobs", Body: QueueOrder{}, Resp: QueueView{}, Errs: []int{409}, H: s.hQueueOrder},
		{M: "POST", P: "/queue/pause", Act: "queue.manage", Class: write, Sum: "Pause or resume the queue", Body: PauseBody{}, Resp: PauseBody{}, H: s.hQueuePause},
		{M: "GET", P: "/queue/stream", Act: "queue.view", Class: read, Sum: "Queue stream", Raw: "text/event-stream", SSE: []sse{{"run", map[string]any{}}, {"queue", map[string]any{}}}, H: s.hQueueStream},
		{M: "GET", P: "/jobs/:id", Act: "queue.view", Class: read, Sum: "A job with its waiting reason", Resp: Job{}, Has: has("id", "fos_studio_jobs"), H: s.hJob},
		{M: "GET", P: "/jobs/:id/stream", Act: "queue.view", Class: read, Sum: "A job's live stream (starts with a snapshot of the run)", Raw: "text/event-stream", SSE: []sse{{"snapshot", Run{}}, {"status", map[string]any{}}, {"step", map[string]any{}}, {"progress", map[string]any{}}, {"segments", map[string]any{}}, {"question", map[string]any{}}, {"answer", map[string]any{}}, {"outcome", map[string]any{}}}, Has: has("id", "fos_studio_jobs"), H: s.hJobStream},
		{M: "POST", P: "/jobs/:id/cancel", Act: "queue.view", Class: write, Sum: "Cancel a job (queued: cancelled; running: cancel_requested)", Resp: Job{}, Errs: []int{409}, Has: has("id", "fos_studio_jobs"), H: s.hJobCancel},
		{M: "PATCH", P: "/jobs/:id", Act: "queue.manage", Class: write, Sum: "Move a waiting job to another worker (or any)", Body: JobMove{}, Resp: Job{}, Errs: []int{409}, Has: has("id", "fos_studio_jobs"), H: s.hJobMove},
		{M: "POST", P: "/runs/:id/answer", Act: "queue.manage", Class: write, Sum: "Answer a run's question", Body: AnswerBody{}, Resp: Run{}, Errs: []int{409}, Has: has("id", "fos_studio_runs"), H: s.hRunAnswer},
		{M: "DELETE", P: "/runs/:id", Act: "queue.manage", Class: write, Sum: "Delete a finished run", Status: 204, Errs: []int{409}, Has: has("id", "fos_studio_runs"), H: s.hRunDelete},
		{M: "GET", P: "/workers", Act: "queue.view", Class: read, Sum: "Studio workers with M06 liveness and the spend card", Resp: WorkerList{}, H: s.hWorkers},
		{M: "POST", P: "/workers", Act: "workers.admin", Class: write, Idem: true, Sum: "Create the Studio profile for an M06 machine (role studio_worker)", Body: WorkerCreate{}, Resp: Worker{}, Status: 201, Errs: []int{409, 503}, H: s.hWorkerCreate},
		{M: "POST", P: "/workers/cloud", Act: "workers.admin", Class: spend, Idem: true, Sum: "Add cloud workers (412 states n × size ≈ $x/h)", Body: CloudWorkersCreate{}, Resp: CloudWorkersResult{}, Status: 201, Errs: []int{412, 503}, H: s.hCloudWorkers},
		{M: "PATCH", P: "/workers/:id", Act: "queue.manage", Class: write, Sum: "Takes work and the device picture (manager), enabled, idle minutes, can grade (admin)", Body: WorkerPatch{}, Resp: Worker{}, Has: has("id", "fos_studio_workers"), H: s.hWorkerPatch},
		{M: "POST", P: "/workers/:id/pause", Act: "queue.manage", Class: write, Sum: "Pause a worker (takes no work)", Body: ConfirmBody{}, Resp: Worker{}, Has: has("id", "fos_studio_workers"), H: s.hWorkerPause},
		{M: "POST", P: "/workers/:id/resume", Act: "queue.manage", Class: spend, Sum: "Resume a worker (a cloud worker's resume is spend)", Body: ConfirmBody{}, Resp: Worker{}, Errs: []int{412}, Has: has("id", "fos_studio_workers"), H: s.hWorkerResume},
		{M: "POST", P: "/workers/:id/resize", Act: "workers.admin", Class: spend, Idem: true, Sum: "Resize a cloud worker (may recreate it with a new id)", Body: ResizeBody{}, Resp: ResizeResult{}, Errs: []int{409, 412}, Has: has("id", "fos_studio_workers"), H: s.hWorkerResize},
		{M: "POST", P: "/workers/:id/preset", Act: "workers.admin", Class: spend, Idem: true, Sum: "Apply a preset to a cloud worker", Body: ResizeBody{}, Resp: ResizeResult{}, Errs: []int{409, 412}, Has: has("id", "fos_studio_workers"), H: s.hWorkerPreset},
		{M: "DELETE", P: "/workers/:id", Act: "workers.admin", Class: destroy, Sum: "Delete a worker (approval; cloud destroys the box through M06)", Resp: Approval202{}, Status: 202, Has: has("id", "fos_studio_workers"), H: s.hWorkerDelete},
		{M: "GET", P: "/worker-presets", Act: "workers.admin", Class: read, Sum: "Builtin and custom presets", Resp: List[Preset]{}, H: s.hPresets},
		{M: "POST", P: "/worker-presets", Act: "workers.admin", Class: write, Idem: true, Sum: "Add a custom preset", Body: PresetInput{}, Resp: Preset{}, Status: 201, H: s.hPresetCreate},
		{M: "PATCH", P: "/worker-presets/:id", Act: "workers.admin", Class: write, Sum: "Edit a custom preset", Body: PresetInput{}, Resp: Preset{}, Errs: []int{409}, H: s.hPresetPatch},
		{M: "DELETE", P: "/worker-presets/:id", Act: "workers.admin", Class: write, Sum: "Delete a custom preset", Status: 204, Errs: []int{409}, H: s.hPresetDelete},
		{M: "GET", P: "/bundle", Act: "workers.admin", Class: read, Sum: "The release bundle (signed URL, 15 min)", Resp: Bundle{}, Errs: []int{503}, H: s.hBundle},

		// ---- library ----
		{M: "GET", P: "/styles", Act: "library.view", Class: read, Sum: "Styles", Query: []qp{{Name: "status", Type: "string"}}, Resp: List[Style]{}, H: s.hStyles},
		{M: "GET", P: "/styles/:id", Act: "library.view", Class: read, Sum: "A style with versions and sources", Resp: Style{}, Has: has("id", "fos_studio_styles"), H: s.hStyle},
		{M: "POST", P: "/styles", Act: "library.admin", Class: write, Idem: true, Sum: "Write a recipe (ready)", Body: StyleInput{}, Resp: Style{}, Status: 201, H: s.hStyleCreate},
		{M: "PATCH", P: "/styles/:id", Act: "library.admin", Class: write, Sum: "Edit a style", Body: StyleInput{}, Resp: Style{}, Has: has("id", "fos_studio_styles"), H: s.hStylePatch},
		{M: "POST", P: "/styles/train", Act: "library.train", Class: spend, Idem: true, Sum: "Train a style from sources", Body: TrainStyle{}, Resp: TrainResult{}, Status: 201, Errs: []int{400, 409, 412}, H: s.hStyleTrain},
		{M: "POST", P: "/styles/:id/sources", Act: "library.train", Class: write, Sum: "Add training sources", Body: StyleSources{}, Resp: Style{}, Errs: []int{400, 409}, Has: has("id", "fos_studio_styles"), H: s.hStyleSources},
		{M: "POST", P: "/styles/:id/revise", Act: "library.train", Class: spend, Idem: true, Sum: "Send a style demo for revision", Body: StyleRevise{}, Resp: JobCreated{}, Status: 201, Errs: []int{409, 412}, Has: has("id", "fos_studio_styles"), H: s.hStyleRevise},
		{M: "POST", P: "/styles/:id/approve", Act: "library.admin", Class: write, Sum: "Approve a style version (ready)", Body: VersionBody{}, Resp: Style{}, Errs: []int{409}, Has: has("id", "fos_studio_styles"), H: s.hStyleApprove},
		{M: "POST", P: "/styles/:id/versions/:n/reject", Act: "library.admin", Class: write, Sum: "Reject a version with lines (each becomes a style rule)", Body: RejectBody{}, Resp: Style{}, Has: has("id", "fos_studio_styles"), H: s.hStyleReject},
		{M: "POST", P: "/styles/:id/versions/:n/unreject", Act: "library.admin", Class: write, Sum: "Unreject a version", Resp: Style{}, Has: has("id", "fos_studio_styles"), H: s.hStyleUnreject},
		{M: "POST", P: "/styles/:id/archive", Act: "library.admin", Class: write, Sum: "Archive a style", Resp: Style{}, Has: has("id", "fos_studio_styles"), H: s.hStyleArchive},
		{M: "POST", P: "/styles/:id/restore", Act: "library.admin", Class: write, Sum: "Restore an archived style", Resp: Style{}, Has: has("id", "fos_studio_styles"), H: s.hStyleRestore},
		{M: "POST", P: "/styles/:id/fork", Act: "library.admin", Class: write, Sum: "Fork an approved version into a new training style", Body: ForkBody{}, Resp: Style{}, Status: 201, Has: has("id", "fos_studio_styles"), H: s.hStyleFork},
		{M: "POST", P: "/styles/:id/media", Act: "library.admin", Class: write, Sum: "Set the style's poster from a final", Body: StyleMedia{}, Resp: Style{}, Has: has("id", "fos_studio_styles"), H: s.hStyleMedia},
		{M: "GET", P: "/skills", Act: "library.view", Class: read, Sum: "The skills mirror (read only)", Resp: List[Skill]{}, H: s.hSkills},
		{M: "GET", P: "/skills/:slug", Act: "library.view", Class: read, Sum: "One skill with its SKILL.md and versions", Resp: Skill{}, Has: has("slug", "fos_studio_skills"), H: s.hSkill},
		{M: "GET", P: "/rules", Act: "library.view", Class: read, Sum: "Rules", Query: []qp{{Name: "scope", Type: "string"}, {Name: "status", Type: "string"}, {Name: "category", Type: "string"}}, Resp: List[Rule]{}, H: s.hRules},
		{M: "POST", P: "/rules", Act: "rules.scoped", Class: write, Idem: true, Sum: "Add a rule (universal needs admin)", Body: RuleInput{}, Resp: Rule{}, Status: 201, H: s.hRuleCreate},
		{M: "PATCH", P: "/rules/:id", Act: "rules.scoped", Class: write, Sum: "Edit a rule", Body: RuleInput{}, Resp: Rule{}, Has: has("id", "fos_studio_rules"), H: s.hRulePatch},
		{M: "POST", P: "/rules/:id/promote", Act: "library.admin", Class: write, Sum: "Promote a suggested rule", Resp: Rule{}, Has: has("id", "fos_studio_rules"), H: s.hRulePromote},
		{M: "POST", P: "/rules/:id/dismiss", Act: "library.admin", Class: write, Sum: "Not now", Resp: Rule{}, Has: has("id", "fos_studio_rules"), H: s.hRuleDismiss},
		{M: "POST", P: "/rules/:id/retire", Act: "library.admin", Class: write, Sum: "Retire a rule", Resp: Rule{}, Has: has("id", "fos_studio_rules"), H: s.hRuleRetire},
		{M: "GET", P: "/imports", Act: "library.admin", Class: read, Sum: "GladOS import runs, newest first (fos-import-glados)", Resp: List[ImportRun]{}, H: s.hImports},
		{M: "GET", P: "/imports/:id", Act: "library.admin", Class: read, Sum: "One import run with its options and report", Resp: ImportRunDetail{}, Has: has("id", "fos_import_runs"), H: s.hImport},
		{M: "GET", P: "/assets", Act: "library.view", Class: read, Sum: "Library assets", Query: []qp{{Name: "kind", Type: "string"}, {Name: "q", Type: "string"}, {Name: "banned", Type: "boolean"}}, Resp: List[Asset]{}, H: s.hAssets},
		{M: "POST", P: "/assets", Act: "library.train", Class: write, Idem: true, Sum: "Add an asset from a completed upload", Body: AssetInput{}, Resp: Asset{}, Status: 201, Errs: []int{409}, H: s.hAssetCreate},
		{M: "PATCH", P: "/assets/:id", Act: "library.admin", Class: write, Sum: "Rename, retag or move an asset", Body: AssetPatch{}, Resp: Asset{}, Has: has("id", "fos_studio_assets"), H: s.hAssetPatch},
		{M: "POST", P: "/assets/:id/ban", Act: "library.admin", Class: write, Sum: "Ban this asset, or this tag plus a universal rule", Body: BanBody{}, Resp: Asset{}, Has: has("id", "fos_studio_assets"), H: s.hAssetBan},
		{M: "POST", P: "/assets/:id/unban", Act: "library.admin", Class: write, Sum: "Unban an asset", Resp: Asset{}, Has: has("id", "fos_studio_assets"), H: s.hAssetUnban},

		// ---- calendar, tracker and posting ----
		{M: "GET", P: "/calendar", Act: "library.view", Class: read, Sum: "A month: 2 slots a day, pillars, targets, unplaced items, Zernio", Query: []qp{{Name: "month", Type: "string", Desc: "YYYY-MM"}}, Resp: CalendarView{}, H: s.hCalendar},
		{M: "POST", P: "/entries", Act: "posts.write", Class: write, Idem: true, Sum: "Place an edit or idea on a day", Body: EntryInput{}, Resp: Entry{}, Status: 201, Errs: []int{409}, H: s.hEntryCreate},
		{M: "PATCH", P: "/entries/:id", Act: "posts.write", Class: write, Sum: "Move or change an entry", Body: EntryInput{}, Resp: Entry{}, Errs: []int{409}, Has: has("id", "fos_studio_entries"), H: s.hEntryPatch},
		{M: "DELETE", P: "/entries/:id", Act: "posts.write", Class: write, Sum: "Remove an entry", Status: 204, Has: has("id", "fos_studio_entries"), H: s.hEntryDelete},
		{M: "POST", P: "/entries/autofill", Act: "posts.write", Class: write, Sum: "Fill free slots with matching unplaced items as drafts", Body: MonthBody{}, Resp: EntriesResult{}, H: s.hAutofill},
		{M: "POST", P: "/entries/confirm", Act: "posts.write", Class: write, Sum: "Keep drafts", Body: MonthBody{}, Resp: EntriesResult{}, H: s.hConfirmDrafts},
		{M: "POST", P: "/entries/discard", Act: "posts.write", Class: write, Sum: "Delete drafts", Body: MonthBody{}, Resp: EntriesResult{}, H: s.hDiscardDrafts},
		{M: "PUT", P: "/pillars", Act: "posts.write", Class: write, Sum: "Weekday pillars", Body: PillarsBody{}, Resp: List[Pillar]{}, Errs: []int{400}, H: s.hPillars},
		{M: "PUT", P: "/targets", Act: "posts.write", Class: write, Sum: "Posts a week per platform", Body: map[string]int{}, Resp: map[string]int{}, H: s.hTargets},
		{M: "GET", P: "/ideas", Act: "library.view", Class: read, Sum: "Find ideas: one query path for the bank, the calendar and chat",
			Desc: "Postgres answers first (full text plus trigram on the title) and always works. mode=semantic adds OptimalEngine's hybrid hits, merged by reciprocal rank (k = 60). index names what answered; oe says when OptimalEngine is not configured (with Set up) or failed. Merged ideas are left out. \"What have I already made about X\" is made=true&q=X.",
			Query: []qp{{Name: "q", Type: "string"}, {Name: "tags", Type: "string", Desc: "Comma-separated; every tag must match"}, {Name: "pillar", Type: "string"},
				{Name: "unscheduled", Type: "boolean", Desc: "No day and not on the calendar"}, {Name: "made", Type: "boolean", Desc: "A video was started from it"},
				{Name: "archived", Type: "boolean"}, {Name: "mode", Type: "string", Enum: []string{"keyword", "semantic"}}, {Name: "cursor", Type: "string"}, {Name: "limit", Type: "integer"}},
			Resp: IdeaSearch{}, H: s.hIdeas},
		{M: "POST", P: "/ideas", Act: "posts.write", Class: write, Idem: true, Sum: "Capture an idea (only a title is required)",
			Desc: "Tags are lowercased and deduped (at most 20, each at most 40). An exact match (the same normalized title and hook) among live ideas is 409 idea_exists with the idea in detail.idea, unless keep_both. Near matches come back as looks_like (at most 3); nothing is merged automatically. captured_at (at most 5 minutes ahead) becomes created_at. A repeated Idempotency-Key replays the first answer.",
			Body: IdeaInput{}, Resp: IdeaCreated{}, Status: 201, Errs: []int{400, 409}, H: s.hIdeaCreate},
		{M: "POST", P: "/ideas/:id/merge", Act: "posts.write", Class: write, Sum: "Merge two ideas (the older one is kept; Undo for 10 minutes)",
			Desc: "The newer idea's hook and body are appended to the kept idea's notes; its links, calendar place and edits move over; it points at the kept one (merged_into). 409 merge_too_long names the field (nothing is cut); 409 already_merged.",
			Body: MergeBody{}, Resp: IdeaMerged{}, Errs: []int{400, 409}, Has: has("id", "fos_studio_ideas"), H: s.hIdeaMerge},
		{M: "POST", P: "/ideas/:id/again", Act: "posts.write", Class: write, Sum: "Make again: a new idea with a reused link to this one", Resp: IdeaAgain{}, Status: 201, Has: has("id", "fos_studio_ideas"), H: s.hIdeaAgain},
		{M: "GET", P: "/ideas/:id/links", Act: "library.view", Class: read, Sum: "An idea's links: origin, made, reused, related", Resp: List[IdeaLink]{}, Has: has("id", "fos_studio_ideas"), H: s.hIdeaLinks},
		{M: "POST", P: "/ideas/:id/links", Act: "posts.write", Class: write, Sum: "Link an idea (a made edit counts a use)", Body: IdeaLinkInput{}, Resp: IdeaLink{}, Status: 201, Errs: []int{400}, Has: has("id", "fos_studio_ideas"), H: s.hIdeaLinkAdd},
		{M: "DELETE", P: "/ideas/:id/links", Act: "posts.write", Class: write, Sum: "Remove one link", Query: []qp{{Name: "kind", Type: "string"}, {Name: "ref", Type: "string"}, {Name: "role", Type: "string"}},
			Status: 204, Errs: []int{400}, Has: has("id", "fos_studio_ideas"), H: s.hIdeaLinkDelete},
		{M: "PATCH", P: "/ideas/:id", Act: "posts.write", Class: write, Sum: "Edit an idea (linking edit_id moves its entry to the video)", Body: IdeaInput{}, Resp: Idea{}, Has: has("id", "fos_studio_ideas"), H: s.hIdeaPatch},
		{M: "DELETE", P: "/ideas/:id", Act: "posts.write", Class: write, Sum: "Archive an idea", Resp: Idea{}, Has: has("id", "fos_studio_ideas"), H: s.hIdeaDelete},
		{M: "POST", P: "/ideas/:id/shoots", Act: "posts.write", Class: write, Sum: "Link a shoot", Body: IdeaShoot{}, Resp: Idea{}, Has: has("id", "fos_studio_ideas"), H: s.hIdeaShootAdd},
		{M: "DELETE", P: "/ideas/:id/shoots/:shoot_id", Act: "posts.write", Class: write, Sum: "Unlink a shoot", Resp: Idea{}, Has: has("id", "fos_studio_ideas", "shoot_id", "fos_studio_shoots"), H: s.hIdeaShootRemove},
		{M: "POST", P: "/ideas/:id/angles", Act: "posts.write", Class: spend, Idem: true, Sum: "Find angles (Apify plus the model)", Body: ConfirmBody{}, Resp: RunStarted{}, Status: 202, Errs: []int{412, 503}, Has: has("id", "fos_studio_ideas"), H: s.hAngles},
		{M: "GET", P: "/ideas/:id/angles/:run", Act: "posts.write", Class: read, Sum: "An angles run", Resp: AngleRun{}, Has: has("id", "fos_studio_ideas", "run", "fos_studio_angle_runs"), H: s.hAngleRun},
		{M: "POST", P: "/ideas/:id/angles/:run/pick", Act: "posts.write", Class: spend, Sum: "Pick an angle (writes the body)", Body: PickBody{}, Resp: AngleRun{}, Errs: []int{409}, Has: has("id", "fos_studio_ideas", "run", "fos_studio_angle_runs"), H: s.hAnglePick},
		{M: "GET", P: "/tracker", Act: "posts.write", Class: read, Sum: "The tracker sheets", Query: []qp{{Name: "sheet", Type: "string", Enum: []string{"videos", "posts"}}, {Name: "sort", Type: "string"}, {Name: "filter", Type: "string"}, {Name: "cursor", Type: "string"}}, Resp: TrackerView{}, H: s.hTracker},
		{M: "PATCH", P: "/tracker/cells", Act: "posts.write", Class: write, Sum: "Write editable cells", Body: TrackerCells{}, Resp: CellsResult{}, H: s.hTrackerCells},
		{M: "GET", P: "/tracker/export", Act: "posts.write", Class: read, Sum: "Export a sheet as CSV (RFC 4180) or xlsx", Query: []qp{{Name: "sheet", Type: "string", Enum: []string{"videos", "posts"}}, {Name: "format", Type: "string", Enum: []string{"csv", "xlsx"}}}, Raw: "text/csv", Fresh: true, H: s.hTrackerExport},
		{M: "POST", P: "/edits/:id/post-runs", Act: "posts.write", Class: send, Idem: true, Sum: "Create a post run and its review approval", Desc: "With confirm: true the user decides the approval in the dialog (decided_by is that user, reason \"confirmed in the dialog\").", Body: PostRunCreate{}, Resp: PostRunCreated{}, Status: 202, Errs: []int{409, 412, 503}, Has: edit, H: s.hPostRunCreate},
		{M: "GET", P: "/post-runs/:id", Act: "posts.write", Class: read, Sum: "A post run", Resp: PostRun{}, Has: has("id", "fos_studio_post_runs"), H: s.hPostRun},
		{M: "POST", P: "/post-runs/:id/retry", Act: "posts.write", Class: send, Sum: "Retry from the failed step (the idempotency key finds a post already made)", Body: PostRunRetry{}, Resp: PostRun{}, Errs: []int{409, 412}, Has: has("id", "fos_studio_post_runs"), H: s.hPostRunRetry},
		{M: "POST", P: "/post-runs/:id/cancel", Act: "posts.write", Class: write, Sum: "Cancel while queued or in review", Resp: PostRun{}, Errs: []int{409}, Has: has("id", "fos_studio_post_runs"), H: s.hPostRunCancel},
		{M: "POST", P: "/edits/:id/publish/preview", Act: "publish.member", Class: read, Sum: "Member publish preview: the Zernio accounts and the limits used", Body: PublishPreviewBody{}, Resp: PublishPreview{}, Errs: []int{409}, Has: edit, H: s.hPublishPreview},
		{M: "POST", P: "/edits/:id/publish", Act: "publish.member", Class: send, Idem: true, Sum: "Member publish (confirm exactly the previewed accounts)", Body: PublishBody{}, Resp: PublishResult{}, Errs: []int{400, 409, 412}, Has: edit, H: s.hPublish},

		// ---- team and settings ----
		{M: "GET", P: "/team", Act: "watch.view", Class: read, Sum: "Handoffs, members and the log (a member gets My work)", Query: []qp{{Name: "state", Type: "string"}, {Name: "member", Type: "string"}}, Resp: TeamView{}, H: s.hTeam},
		{M: "POST", P: "/edits/:id/handoff", Act: "handoff.send", Class: write, Sum: "Send for approval, send back, take over, release or keep", Body: HandoffBody{}, Resp: Edit{}, Errs: []int{409}, Has: edit, H: s.hHandoff},
		{M: "GET", P: "/settings", Act: "settings.view", Class: read, Sum: "Studio settings", Resp: Settings{}, H: s.hSettings},
		{M: "PATCH", P: "/settings", Act: "settings.admin", Class: write, Sum: "Change Studio settings", Body: SettingsPatch{}, Resp: Settings{}, Errs: []int{400}, H: s.hSettingsPatch},
	}
}

// WorkerRoutes is the §5.4 machine-token protocol (R2).
func (s *Service) WorkerRoutes() []route {
	job := has("id", "fos_studio_jobs")
	return []route{
		{M: "GET", P: "/jobs", Worker: true, Class: read, Sum: "Poll: what this worker may take (queue=1) or its own jobs (status=)", Query: []qp{{Name: "queue", Type: "string", Enum: []string{"1"}}, {Name: "status", Type: "string", Enum: []string{"queued", "running"}}}, Resp: PollReply{}, H: s.wPoll},
		{M: "POST", P: "/jobs/:id/claim", Worker: true, Class: write, Sum: "Claim a job (409 with one reason from §6.4)", Resp: ClaimPayload{}, Errs: []int{409}, Has: job, H: s.wClaim},
		{M: "PATCH", P: "/jobs/:id", Worker: true, Class: write, Sum: "Set the job's status line", Body: JobPatchWorker{}, Resp: Job{}, Errs: []int{409}, Has: job, H: s.wJobPatch},
		{M: "POST", P: "/jobs/:id/finish", Worker: true, Class: write, Sum: "Finish a job (idempotent for the same status)", Body: FinishBody{}, Resp: Job{}, Errs: []int{400, 409}, Has: job, H: s.wFinish},
		{M: "GET", P: "/jobs/:id", Worker: true, Class: read, Sum: "A job's status (the grade handoff polls it)", Resp: JobStatusView{}, Has: job, H: s.wJobStatus},
		{M: "POST", P: "/jobs", Worker: true, Class: write, Sum: "Ask for a grade job for the parent running here", Body: GradeRequest{}, Resp: Job{}, Status: 201, Errs: []int{409}, H: s.wGrade},
		{M: "GET", P: "/jobs/:id/inputs", Worker: true, Class: read, Sum: "Fresh signed input URLs", Resp: InputsReply{}, Errs: []int{409}, Has: job, H: s.wInputs},
		{M: "POST", P: "/progress", Worker: true, Class: write, Sum: "Report progress (at most 2 a second per run; step changes always pass)", Body: ProgressInput{}, Resp: ProgressReply{}, Errs: []int{409, 429}, H: s.wProgress},
		{M: "GET", P: "/runs/:id", Worker: true, Class: read, Sum: "A run's question and answer", Resp: RunAnswerView{}, Has: has("id", "fos_studio_runs"), H: s.wRun},
		{M: "POST", P: "/runs/join", Worker: true, Class: write, Sum: "Join a terminal run (origin terminal)", Body: RunJoin{}, Resp: Run{}, H: s.wRunJoin},
		{M: "PATCH", P: "/revisions/:id", Worker: true, Class: write, Sum: "Move a note the job carries (fixing, fixed, cant_do)", Body: RevisionPatch{}, Resp: Note{}, Errs: []int{400, 409}, Has: has("id", "fos_studio_notes"), H: s.wRevision},
		{M: "PATCH", P: "/edits/:id", Worker: true, Class: write, Sum: "Name, stage (in_edit) or progress", Body: WorkerEditPatch{}, Resp: Edit{}, Errs: []int{409}, Has: has("id", "fos_studio_edits"), H: s.wEditPatch},
		{M: "POST", P: "/uploads", Worker: true, Class: write, Sum: "Open a worker_output upload", Body: UploadCreate{}, Resp: UploadOpened{}, Status: 201, Errs: []int{400}, H: s.wUploadOpen},
		{M: "PUT", P: "/uploads/:id/parts/:n", Worker: true, Class: write, Sum: "Upload one part", Resp: PartResult{}, Errs: []int{400, 409}, Has: has("id", "fos_studio_uploads"), H: s.hUploadPart},
		{M: "POST", P: "/uploads/:id/complete", Worker: true, Class: write, Sum: "Complete an upload", Body: CompleteBody{}, Resp: UploadDone{}, Errs: []int{409}, Has: has("id", "fos_studio_uploads"), H: s.hUploadComplete},
		{M: "POST", P: "/versions", Worker: true, Class: write, Sum: "Register a version (the edit moves to review)", Body: VersionCreate{}, Resp: Version{}, Status: 201, Errs: []int{409}, H: s.wVersion},
		{M: "POST", P: "/footage/:clip_id/index", Worker: true, Class: write, Sum: "Land a clip's index (probe, shots, transcript, sheets) or a photo's thumb", Body: IndexInput{}, Resp: IndexResult{}, Errs: []int{400}, Has: has("clip_id", "fos_studio_clips"), H: s.wIndex},
		{M: "POST", P: "/skills", Worker: true, Class: write, Sum: "Sync the skills manifest", Body: SkillSync{}, Resp: SkillSyncResult{}, Errs: []int{400}, H: s.wSkills},
		{M: "PATCH", P: "/style-sources/:id", Worker: true, Class: write, Sum: "Report a training source", Body: StyleSourcePatch{}, Resp: StyleSource{}, Errs: []int{409}, Has: has("id", "fos_studio_style_sources"), H: s.wStyleSource},
		{M: "POST", P: "/styles/:id/demo", Worker: true, Class: write, Sum: "Post a style demo (review)", Body: StyleDemo{}, Resp: Style{}, Errs: []int{409}, Has: has("id", "fos_studio_styles"), H: s.wStyleDemo},
		{M: "POST", P: "/assets/:id/used", Worker: true, Class: write, Sum: "Count an asset's use", Body: AssetUsed{}, Status: 204, Has: has("id", "fos_studio_assets"), H: s.wAssetUsed},
		{M: "GET", P: "/bundle", Worker: true, Class: read, Sum: "302 to the signed release bundle", Raw: "redirect", Errs: []int{503}, H: s.wBundle},
	}
}

func footageQuery() []qp {
	out := []qp{{Name: "q", Type: "string"}}
	for _, f := range []string{"time_of_day", "setting", "energy", "activity", "shot_type", "orientation", "source_id", "shoot_id", "from", "to", "cursor"} {
		out = append(out, qp{Name: f, Type: "string"})
	}
	return append(out, qp{Name: "has_speech", Type: "boolean"}, qp{Name: "semantic", Type: "string", Enum: []string{"1"}}, qp{Name: "limit", Type: "integer"})
}

func editSearchQuery() []qp {
	out := []qp{{Name: "q", Type: "string"}, {Name: "stage", Type: "string", Desc: "comma list of raw, in_progress, review, finished, posted"}}
	for _, f := range []string{"format", "style_id", "shoot_id", "due_from", "due_to", "posted_from", "posted_to", "cursor"} {
		out = append(out, qp{Name: f, Type: "string"})
	}
	return append(out, qp{Name: "limit", Type: "integer"})
}

// Register mounts Studio's session routes, its worker protocol, its agent
// and tools (call it from founderos.RegisterRoutes).
func Register(r *gin.RouterGroup, d *platform.Deps) {
	s := Attach(d)
	g := r.Group("/studio")
	for _, rt := range s.Routes() {
		chain := []gin.HandlerFunc{}
		if len(rt.Has) > 0 {
			chain = append(chain, s.hasRows(rt.Has))
		}
		chain = append(chain, rt.H)
		d.Routes.Handle(g, rt.M, rt.P, platform.RouteOpt{Module: Module, Role: MinRole(rt.Act), Class: rt.Class, Idempotent: rt.Idem, FreshAuth: rt.Fresh}, chain...)
	}
	if w := d.Routes.Worker(); w != nil {
		wg := w.Group("/studio")
		for _, rt := range s.WorkerRoutes() {
			chain := []gin.HandlerFunc{s.requireProfile}
			if len(rt.Has) > 0 {
				chain = append(chain, s.hasRows(rt.Has))
			}
			chain = append(chain, rt.H)
			d.Routes.Handle(wg, rt.M, rt.P, platform.RouteOpt{Module: Module, Class: rt.Class, MachineRoles: []string{"studio_worker"}}, chain...)
		}
	}
	s.registerAgent()
}

// RouteHas is a route's path-param tables (tests and the fixture list).
func RouteHas(r route) map[string]string { return r.Has }

// RoutePath is a route's path relative to /studio.
func RoutePath(r route) string { return r.P }

// FixtureName is the tenancy fixture id name for a table.
func FixtureName(table string) string {
	n := strings.TrimPrefix(table, "fos_studio_")
	if n == "entries" {
		return "m02_entry"
	}
	return "m02_" + strings.TrimSuffix(n, "s")
}
