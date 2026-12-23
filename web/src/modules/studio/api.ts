import { queryOptions } from '@tanstack/react-query';
import { api } from '@/api/client';
import type { components, paths } from '@/api/schema';
import { getWorkspaceId } from '@/api/workspace';
import { ApiError, errorBodyMessage, reach } from '@/lib/api-error';

/**
 * M02 Studio data (spec/modules/M02-studio.md §5.3), typed from the contract
 * fragment docs/founderos/openapi/studio.yaml through the generated client.
 * Every query key starts with 'studio', so the workspace event stream's
 * `studio` topic refreshes all of them (cards, the brief, the queue).
 */
type S = components['schemas'];
export type Ref = S['StudioRef'];
export type RefState = S['StudioRefState'];
export type Edit = S['StudioEdit'];
export type EditDetail = S['StudioEditDetail'];
export type EditHit = S['StudioEditSearchItem'];
export type Version = S['StudioVersion'];
export type Note = S['StudioNote'];
export type Post = S['StudioPost'];
export type PostRun = S['StudioPostRun'];
export type Job = S['StudioJob'];
export type Run = S['StudioRun'];
export type Worker = S['StudioWorker'];
export type WorkerList = S['StudioWorkerList'];
export type Preset = S['StudioPreset'];
export type QueueView = S['StudioQueueView'];
export type Shoot = S['StudioShoot'];
export type Clip = S['StudioClip'];
export type ShotHit = S['StudioShotHit'];
export type ShotSearch = S['StudioShotSearch'];
export type ShotDetail = S['StudioShotDetail'];
export type PhotoHit = S['StudioPhotoHit'];
export type PhotoSearch = S['StudioPhotoSearch'];
export type FootageStatus = S['StudioFootageStatus'];
export type Source = S['StudioSource'];
export type DumpView = S['StudioDumpView'];
export type DumpPlan = S['StudioDumpPlan'];
export type Style = S['StudioStyle'];
export type Skill = S['StudioSkill'];
export type Rule = S['StudioRule'];
export type Asset = S['StudioAsset'];
export type CalendarView = S['StudioCalendarView'];
export type Entry = S['StudioEntry'];
export type Idea = S['StudioIdea'];
export type IdeaSearch = S['StudioIdeaSearch'];
export type IdeaCreated = S['StudioIdeaCreated'];
export type IdeaInput = S['StudioIdeaInput'];
export type IdeaLink = S['StudioIdeaLink'];
export type IdeaMerged = S['StudioIdeaMerged'];
export type LooksLike = S['StudioLooksLike'];
export type QueueSummary = S['StudioQueueSummary'];
export type ReviewRow = S['StudioReviewRow'];
export type StyleVersion = S['StudioStyleVersion'];
export type StyleSource = S['StudioStyleSource'];
export type ImportRun = S['StudioImportRun'];
export type ImportRunDetail = S['StudioImportRunDetail'];
export type Device = NonNullable<Worker['device']>;
export type AngleRun = S['StudioAngleRun'];
export type Pillar = S['StudioPillar'];
export type TrackerView = S['StudioTrackerView'];
export type TeamView = S['StudioTeamView'];
export type Settings = S['StudioSettings'];
export type StatusView = S['StudioStatusView'];
export type Brief = S['StudioBrief'];
export type ThreadRow = S['StudioThreadRow'];
export type Mention = S['StudioMention'];
export type Action = S['StudioAction'];
export type FilesView = S['StudioFilesView'];
export type CompareView = S['StudioCompareView'];
export type Timeline = S['StudioTimeline'];
export type PublishPreview = S['StudioPublishPreview'];

/** A failed Studio call: status, stable code, the message and the Set up href when there is one. */
export class StudioError extends ApiError {
  readonly detail: unknown;
  readonly setup: string | undefined;
  readonly ref: string | undefined;
  constructor(message: string, status: number, code?: string, detail?: unknown, setup?: string, ref?: string) {
    super(message, status, code);
    this.name = 'StudioError';
    this.detail = detail;
    this.setup = setup;
    this.ref = ref;
  }
}

/** A 412 confirm_required: the cost or loss line to show before re-sending with confirm: true. */
export function confirmLine(e: unknown): string | null {
  return e instanceof StudioError && e.status === 412 && e.code === 'confirm_required' ? e.message : null;
}

/** A 202 that parked the action behind an approval. */
export function approvalOf(v: unknown): string | null {
  return v && typeof v === 'object' && typeof (v as { approval_id?: unknown }).approval_id === 'string' ? (v as { approval_id: string }).approval_id : null;
}

function toError(status: number, body: unknown, what: string): StudioError {
  const { message, code } = errorBodyMessage(body);
  const inner = body && typeof body === 'object' ? (body as { error?: { detail?: unknown; setup?: unknown; ref?: unknown } }).error : undefined;
  const o = inner && typeof inner === 'object' ? inner : {};
  return new StudioError(
    message ?? `${what} failed (HTTP ${status}).`,
    status,
    code,
    (o as { detail?: unknown }).detail,
    typeof (o as { setup?: unknown }).setup === 'string' ? ((o as { setup: string }).setup) : undefined,
    typeof (o as { ref?: unknown }).ref === 'string' ? ((o as { ref: string }).ref) : undefined,
  );
}

/** A fresh Idempotency-Key for one create or money action. */
export function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `k-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Every Studio path in the contract; a typo here is a type error. */
export type StudioPath = Extract<keyof paths, `/api/v1/fos/studio/${string}`>;
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Init = { path?: Record<string, string | number>; query?: Record<string, unknown>; body?: unknown; idem?: boolean; what?: string };
type Caller = (url: string, init: object) => Promise<{ data?: unknown; error?: unknown; response: Response }>;

function cleanQuery(q: Record<string, unknown> | undefined) {
  if (!q) return undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)) continue;
    out[k] = Array.isArray(v) ? v.join(',') : v;
  }
  return out;
}

/** One Studio call through the app client (cookies, CSRF, X-Workspace-ID). */
export async function studio<T>(method: Method, path: StudioPath, init: Init = {}): Promise<T> {
  const url = path.replace(/\{(\w+)\}/g, (_, k: string) => encodeURIComponent(String(init.path?.[k] ?? '')));
  const call = (api as unknown as Record<Method, Caller>)[method].bind(api);
  const headers: Record<string, string> = {};
  if (init.idem) headers['Idempotency-Key'] = newKey();
  const { data, error, response } = await reach(() =>
    call(url, {
      params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' }, query: cleanQuery(init.query) },
      ...(init.body !== undefined ? { body: init.body } : {}),
      headers,
    }),
  );
  if (!response.ok) throw toError(response.status, error, init.what ?? 'Studio');
  return data as T;
}

// ---- keys (all under the studio topic) ----

export const studioKeys = {
  all: ['studio'] as const,
  status: ['studio', 'status'] as const,
  brief: ['studio', 'brief'] as const,
  threads: (f: object = {}) => ['studio', 'threads', f] as const,
  refs: (refs: string[]) => ['studio', 'refs', refs] as const,
  mentions: (q: string, kinds: string) => ['studio', 'mentions', q, kinds] as const,
  edits: (f: object) => ['studio', 'edits', 'search', f] as const,
  edit: (id: string) => ['studio', 'edits', id] as const,
  files: (id: string) => ['studio', 'edits', id, 'files'] as const,
  compare: (id: string, a: number, b: number) => ['studio', 'edits', id, 'compare', a, b] as const,
  timeline: (id: string) => ['studio', 'edits', id, 'timeline'] as const,
  shoots: (state: string) => ['studio', 'shoots', state] as const,
  shoot: (id: string) => ['studio', 'shoots', id] as const,
  footage: (f: object) => ['studio', 'footage', 'search', f] as const,
  shot: (id: string) => ['studio', 'footage', 'shots', id] as const,
  footageStatus: ['studio', 'footage', 'status'] as const,
  photos: (f: object) => ['studio', 'photos', f] as const,
  sources: ['studio', 'sources'] as const,
  dump: (sourceId: string) => ['studio', 'dump', sourceId] as const,
  queue: ['studio', 'queue'] as const,
  job: (id: string) => ['studio', 'jobs', id] as const,
  workers: ['studio', 'workers'] as const,
  presets: ['studio', 'worker-presets'] as const,
  styles: (status: string) => ['studio', 'styles', status] as const,
  style: (id: string) => ['studio', 'styles', 'one', id] as const,
  skills: ['studio', 'skills'] as const,
  skill: (slug: string) => ['studio', 'skills', slug] as const,
  rules: (f: object) => ['studio', 'rules', f] as const,
  assets: (f: object) => ['studio', 'assets', f] as const,
  calendar: (month: string) => ['studio', 'calendar', month] as const,
  ideas: ['studio', 'ideas'] as const,
  angles: (idea: string, run: string) => ['studio', 'ideas', idea, 'angles', run] as const,
  tracker: (sheet: string) => ['studio', 'tracker', sheet] as const,
  postRun: (id: string) => ['studio', 'post-runs', id] as const,
  team: ['studio', 'team'] as const,
  settings: ['studio', 'settings'] as const,
};

// ---- chat ----

export const statusQuery = queryOptions({ queryKey: studioKeys.status, queryFn: () => studio<StatusView>('GET', '/api/v1/fos/studio/status', { what: 'Loading Studio' }) });
export const briefQuery = queryOptions({ queryKey: studioKeys.brief, queryFn: () => studio<Brief>('GET', '/api/v1/fos/studio/brief', { what: 'Loading the brief' }) });

export type ThreadFilter = { q?: string; about?: string; archived?: boolean };
export const threadsQuery = (f: ThreadFilter = {}) =>
  queryOptions({
    queryKey: studioKeys.threads(f),
    queryFn: () => studio<S['StudioListThreadRow']>('GET', '/api/v1/fos/studio/threads', { query: { q: f.q, about: f.about, archived: f.archived ? 'true' : undefined }, what: 'Loading chats' }),
  });

export function createThread(body: S['StudioThreadCreate']) {
  return studio<S['StudioThreadCreated']>('POST', '/api/v1/fos/studio/threads', { body, idem: true, what: 'Starting the chat' });
}
export function setSubject(threadId: string, subject: Ref | null, via: 'player' | 'mention' | 'pick' | 'about' | 'clear') {
  return studio<S['StudioSubjectResult']>('PUT', '/api/v1/fos/studio/threads/{id}/subject', { path: { id: threadId }, body: { subject, via }, what: 'Pinning the subject' });
}
/** The inline player to restore under its card (W09-07). */
export const threadPlayerQuery = (threadId: string) =>
  queryOptions({
    queryKey: [...studioKeys.threads(), threadId, 'player'] as const,
    queryFn: () => studio<S['StudioThreadPlayer']>('GET', '/api/v1/fos/studio/threads/{id}/player', { path: { id: threadId }, what: 'Loading the player' }),
    staleTime: Infinity,
  });
export function savePlayer(threadId: string, body: S['StudioPlayerBody']) {
  return studio<void>('PUT', '/api/v1/fos/studio/threads/{id}/player', { path: { id: threadId }, body, what: 'Saving the player' });
}
export function markRead(threadId: string, seq: number) {
  return studio<void>('PUT', '/api/v1/fos/studio/threads/{id}/read', { path: { id: threadId }, body: { seq }, what: 'Marking read' });
}
export const refsQuery = (refs: string[]) =>
  queryOptions({
    queryKey: studioKeys.refs(refs),
    queryFn: () => studio<S['StudioListRefState']>('GET', '/api/v1/fos/studio/refs', { query: { refs: refs.slice(0, 50).join(',') }, what: 'Loading cards' }),
    enabled: refs.length > 0,
  });
export const mentionsQuery = (q: string, kinds = 'edit,shoot,style,shot') =>
  queryOptions({ queryKey: studioKeys.mentions(q, kinds), queryFn: () => studio<S['StudioListMention']>('GET', '/api/v1/fos/studio/mentions', { query: { q, kinds }, what: 'Searching' }) });

/** The user's own action (a card button, a write command, Note mode or Watch), §5.3 POST /actions. */
export function doAction(body: { tool: string; args: Record<string, unknown>; via: 'card' | 'note_mode' | 'command' | 'watch'; thread_id?: string | null; confirm?: boolean }) {
  return studio<S['StudioActionResult']>('POST', '/api/v1/fos/studio/actions', { body, idem: true, what: 'Running it' });
}
export function undoAction(id: string) {
  return studio<S['StudioActionResult']>('POST', '/api/v1/fos/studio/actions/{id}/undo', { path: { id }, idem: true, what: 'Undo' });
}

// ---- edits and review ----

export type EditFilter = { q?: string; stage?: string; format?: string; shoot_id?: string; limit?: number };
export const editsQuery = (f: EditFilter = {}) =>
  queryOptions({ queryKey: studioKeys.edits(f), queryFn: () => studio<S['StudioListEditSearchItem']>('GET', '/api/v1/fos/studio/edits/search', { query: { ...f }, what: 'Finding videos' }) });
export const editQuery = (id: string) =>
  queryOptions({ queryKey: studioKeys.edit(id), queryFn: () => studio<EditDetail>('GET', '/api/v1/fos/studio/edits/{id}', { path: { id }, what: 'Loading the video' }) });
export const filesQuery = (id: string) =>
  queryOptions({ queryKey: studioKeys.files(id), queryFn: () => studio<FilesView>('GET', '/api/v1/fos/studio/edits/{id}/files', { path: { id }, what: 'Loading files' }) });
export const compareQuery = (id: string, a: number, b: number) =>
  queryOptions({ queryKey: studioKeys.compare(id, a, b), queryFn: () => studio<CompareView>('GET', '/api/v1/fos/studio/edits/{id}/compare', { path: { id }, query: { a, b }, what: 'Comparing' }) });
export const timelineQuery = (id: string) =>
  queryOptions({ queryKey: studioKeys.timeline(id), queryFn: () => studio<Timeline>('GET', '/api/v1/fos/studio/edits/{id}/timeline', { path: { id }, what: 'Loading the timeline' }) });

export function beginEdit(body: S['StudioBeginEdit']) {
  return studio<S['StudioBeginResult'] | S['StudioApproval202']>('POST', '/api/v1/fos/studio/edits/begin', { body, idem: true, what: 'Beginning the edit' });
}
export function patchEdit(id: string, body: S['StudioEditPatch']) {
  return studio<Edit>('PATCH', '/api/v1/fos/studio/edits/{id}', { path: { id }, body, what: 'Saving the video' });
}
export function approveEdit(id: string, version: number) {
  return studio<Edit>('POST', '/api/v1/fos/studio/edits/{id}/approve', { path: { id }, body: { version }, what: 'Approving' });
}
export function unapproveEdit(id: string) {
  return studio<Edit>('POST', '/api/v1/fos/studio/edits/{id}/unapprove', { path: { id }, what: 'Unapproving' });
}
export function markSeen(id: string, version: number) {
  return studio<void>('POST', '/api/v1/fos/studio/edits/{id}/seen', { path: { id }, body: { version }, what: 'Marking seen' });
}
export function rerender(id: string, body: S['StudioRerenderBody']) {
  return studio<S['StudioJobCreated'] | S['StudioApproval202']>('POST', '/api/v1/fos/studio/edits/{id}/rerender', { path: { id }, body, idem: true, what: 'Re-rendering' });
}
export function markPosted(id: string, body: S['StudioMarkPosted']) {
  return studio<Post>('POST', '/api/v1/fos/studio/edits/{id}/posts', { path: { id }, body, idem: true, what: 'Marking posted' });
}
export function patchPost(id: string, body: S['StudioPostPatch']) {
  return studio<Post>('PATCH', '/api/v1/fos/studio/posts/{id}', { path: { id }, body, what: 'Saving the post' });
}
export function addNote(editId: string, body: S['StudioNoteInput']) {
  return studio<Note>('POST', '/api/v1/fos/studio/edits/{id}/notes', { path: { id: editId }, body, idem: true, what: 'Saving the note' });
}
export function patchNote(id: string, body: S['StudioNotePatch']) {
  return studio<Note>('PATCH', '/api/v1/fos/studio/notes/{id}', { path: { id }, body, what: 'Saving the note' });
}
export function deleteNote(id: string) {
  return studio<void>('DELETE', '/api/v1/fos/studio/notes/{id}', { path: { id }, what: 'Deleting the note' });
}
export function resolveNote(id: string) {
  return studio<Note>('POST', '/api/v1/fos/studio/notes/{id}/resolve', { path: { id }, what: 'Resolving' });
}
export function reopenNote(id: string) {
  return studio<Note>('POST', '/api/v1/fos/studio/notes/{id}/reopen', { path: { id }, what: 'Reopening' });
}
export function requestRevision(id: string, body: S['StudioRevisionRequest']) {
  return studio<S['StudioRevisionResult'] | S['StudioApproval202']>('POST', '/api/v1/fos/studio/edits/{id}/revisions', { path: { id }, body, idem: true, what: 'Requesting the revision' });
}
export function handoff(id: string, body: S['StudioHandoffBody']) {
  return studio<Edit>('POST', '/api/v1/fos/studio/edits/{id}/handoff', { path: { id }, body, what: 'Handing off' });
}

// ---- footage ----

export type FootageFilter = { q?: string; time_of_day?: string; setting?: string; energy?: string; activity?: string; shot_type?: string; orientation?: string; shoot_id?: string; source_id?: string; has_speech?: boolean; from?: string; to?: string };
export const footageQuery = (f: FootageFilter) =>
  queryOptions({ queryKey: studioKeys.footage(f), queryFn: () => studio<ShotSearch>('GET', '/api/v1/fos/studio/footage/search', { query: { ...f, semantic: 1, limit: 50 }, what: 'Searching footage' }) });
export const shotQuery = (id: string) =>
  queryOptions({ queryKey: studioKeys.shot(id), queryFn: () => studio<ShotDetail>('GET', '/api/v1/fos/studio/footage/shots/{id}', { path: { id }, what: 'Loading the shot' }) });
export const footageStatusQuery = queryOptions({ queryKey: studioKeys.footageStatus, queryFn: () => studio<FootageStatus>('GET', '/api/v1/fos/studio/footage/status', { what: 'Loading the index' }) });
export const photosQuery = (f: FootageFilter) =>
  queryOptions({ queryKey: studioKeys.photos(f), queryFn: () => studio<PhotoSearch>('GET', '/api/v1/fos/studio/photos/search', { query: { q: f.q, time_of_day: f.time_of_day, setting: f.setting, shoot_id: f.shoot_id, limit: 50 }, what: 'Searching photos' }) });
export const sourcesQuery = queryOptions({ queryKey: studioKeys.sources, queryFn: () => studio<S['StudioListSource']>('GET', '/api/v1/fos/studio/sources', { what: 'Loading sources' }) });
export function addSource(body: S['StudioSourceCreate']) {
  return studio<Source>('POST', '/api/v1/fos/studio/sources', { body, idem: true, what: 'Adding the folder' });
}
export function scanSource(id: string) {
  return studio<S['StudioScanStarted']>('POST', '/api/v1/fos/studio/sources/{id}/scan', { path: { id }, what: 'Scanning' });
}
export function removeSource(id: string) {
  return studio<S['StudioApproval202']>('DELETE', '/api/v1/fos/studio/sources/{id}', { path: { id }, what: 'Removing the source' });
}
export const dumpQuery = (sourceId: string) =>
  queryOptions({ queryKey: studioKeys.dump(sourceId), queryFn: () => studio<DumpView>('GET', '/api/v1/fos/studio/dump', { query: { source_id: sourceId }, what: 'Loading the dump' }) });
export function makePlan(sourceId: string) {
  return studio<DumpPlan>('POST', '/api/v1/fos/studio/dump/plans', { body: { source_id: sourceId }, idem: true, what: 'Organizing' });
}
export function editPlan(id: string, body: S['StudioPlanEdit']) {
  return studio<DumpPlan>('PATCH', '/api/v1/fos/studio/dump/plans/{id}', { path: { id }, body, what: 'Changing the plan' });
}
export function applyPlan(id: string) {
  return studio<DumpPlan>('POST', '/api/v1/fos/studio/dump/plans/{id}/apply', { path: { id }, what: 'Organizing' });
}
export function undoPlan(id: string) {
  return studio<DumpPlan>('POST', '/api/v1/fos/studio/dump/plans/{id}/undo', { path: { id }, what: 'Undo' });
}
export const shootsQuery = (state: 'raw' | 'all' = 'all') =>
  queryOptions({ queryKey: studioKeys.shoots(state), queryFn: () => studio<S['StudioListShoot']>('GET', '/api/v1/fos/studio/shoots', { query: { state }, what: 'Loading shoots' }) });
export const shootQuery = (id: string) =>
  queryOptions({ queryKey: studioKeys.shoot(id), queryFn: () => studio<Shoot>('GET', '/api/v1/fos/studio/shoots/{id}', { path: { id }, what: 'Loading the shoot' }) });
export function patchShoot(id: string, body: S['StudioShootPatch']) {
  return studio<Shoot>('PATCH', '/api/v1/fos/studio/shoots/{id}', { path: { id }, body, what: 'Saving the shoot' });
}
export function passShoot(id: string, userId: string | null) {
  return studio<Shoot>('POST', '/api/v1/fos/studio/shoots/{id}/pass', { path: { id }, body: { user_id: userId }, what: 'Passing the shoot' });
}
export function assignClips(shootId: string, clipIds: string[]) {
  return studio<S['StudioAssignResult']>('POST', '/api/v1/fos/studio/shoots/{id}/clips', { path: { id: shootId }, body: { clip_ids: clipIds }, what: 'Assigning files' });
}

/** Chunked upload (§5.3): open, PUT 50 MB parts, complete. Reports each part. */
export async function uploadFile(file: Blob & { name: string; type: string }, purpose: 'footage' | 'asset' | 'style_source', onPart?: (done: number, total: number) => void) {
  const opened = await studio<S['StudioUploadOpened']>('POST', '/api/v1/fos/studio/uploads', { body: { purpose, name: file.name, size_bytes: file.size, content_type: file.type || 'application/octet-stream' }, idem: true, what: 'Starting the upload' });
  for (let n = 1; n <= opened.parts_total; n++) {
    const part = file.slice((n - 1) * opened.chunk_bytes, n * opened.chunk_bytes);
    await studio<S['StudioPartResult']>('PUT', '/api/v1/fos/studio/uploads/{id}/parts/{n}', { path: { id: opened.id, n }, body: part, what: 'Uploading' });
    onPart?.(n, opened.parts_total);
  }
  return studio<S['StudioUploadDone']>('POST', '/api/v1/fos/studio/uploads/{id}/complete', { path: { id: opened.id }, body: {}, what: 'Finishing the upload' });
}

// ---- queue, jobs and workers ----

export const queueQuery = queryOptions({ queryKey: studioKeys.queue, queryFn: () => studio<QueueView>('GET', '/api/v1/fos/studio/queue', { what: 'Loading the queue' }) });
export function reorderQueue(order: string[]) {
  return studio<{ next: Job[] }>('PATCH', '/api/v1/fos/studio/queue', { body: { order }, what: 'Reordering' });
}
export function pauseQueue(paused: boolean) {
  return studio<{ paused: boolean }>('POST', '/api/v1/fos/studio/queue/pause', { body: { paused }, what: paused ? 'Pausing the queue' : 'Resuming the queue' });
}
export const jobQuery = (id: string) => queryOptions({ queryKey: studioKeys.job(id), queryFn: () => studio<Job>('GET', '/api/v1/fos/studio/jobs/{id}', { path: { id }, what: 'Loading the job' }) });
export function cancelJob(id: string) {
  return studio<Job>('POST', '/api/v1/fos/studio/jobs/{id}/cancel', { path: { id }, what: 'Cancelling' });
}
export function moveJob(id: string, workerId: string | null) {
  return studio<Job>('PATCH', '/api/v1/fos/studio/jobs/{id}', { path: { id }, body: { worker_id: workerId }, what: 'Moving the job' });
}
export function answerRun(id: string, answer: 'approved' | 'declined') {
  return studio<Run>('POST', '/api/v1/fos/studio/runs/{id}/answer', { path: { id }, body: { answer }, what: 'Answering' });
}
export const workersQuery = queryOptions({ queryKey: studioKeys.workers, queryFn: () => studio<WorkerList>('GET', '/api/v1/fos/studio/workers', { what: 'Loading workers' }) });
export const presetsQuery = queryOptions({ queryKey: studioKeys.presets, queryFn: () => studio<S['StudioListPreset']>('GET', '/api/v1/fos/studio/worker-presets', { what: 'Loading presets' }) });
export function createWorkerProfile(computerId: string, canGrade: boolean) {
  return studio<Worker>('POST', '/api/v1/fos/studio/workers', { body: { computer_id: computerId, can_grade: canGrade }, idem: true, what: 'Adding the worker' });
}
export function addCloudWorkers(body: S['StudioCloudWorkersCreate']) {
  return studio<S['StudioCloudWorkersResult']>('POST', '/api/v1/fos/studio/workers/cloud', { body, idem: true, what: 'Adding cloud workers' });
}
export function patchWorker(id: string, body: S['StudioWorkerPatch']) {
  return studio<Worker>('PATCH', '/api/v1/fos/studio/workers/{id}', { path: { id }, body, what: 'Saving the worker' });
}
export function pauseWorker(id: string, paused: boolean, confirm?: boolean) {
  return paused
    ? studio<Worker>('POST', '/api/v1/fos/studio/workers/{id}/pause', { path: { id }, body: {}, what: 'Pausing' })
    : studio<Worker>('POST', '/api/v1/fos/studio/workers/{id}/resume', { path: { id }, body: { confirm }, idem: true, what: 'Resuming' });
}
export function resizeWorker(id: string, size: string, confirm?: boolean) {
  return studio<S['StudioResizeResult']>('POST', '/api/v1/fos/studio/workers/{id}/resize', { path: { id }, body: { size, confirm }, idem: true, what: 'Resizing' });
}
export function deleteWorker(id: string) {
  return studio<S['StudioApproval202']>('DELETE', '/api/v1/fos/studio/workers/{id}', { path: { id }, what: 'Removing the worker' });
}

// ---- library ----

export const stylesQuery = (status = '') =>
  queryOptions({ queryKey: studioKeys.styles(status), queryFn: () => studio<S['StudioListStyle']>('GET', '/api/v1/fos/studio/styles', { query: { status }, what: 'Loading styles' }) });
export const styleQuery = (id: string) => queryOptions({ queryKey: studioKeys.style(id), queryFn: () => studio<Style>('GET', '/api/v1/fos/studio/styles/{id}', { path: { id }, what: 'Loading the style' }) });
export function trainStyle(body: S['StudioTrainStyle']) {
  return studio<S['StudioTrainResult']>('POST', '/api/v1/fos/studio/styles/train', { body, idem: true, what: 'Training the style' });
}
export function createStyle(body: S['StudioStyleInput']) {
  return studio<Style>('POST', '/api/v1/fos/studio/styles', { body, idem: true, what: 'Saving the recipe' });
}
export function styleAction(id: string, action: 'approve' | 'archive' | 'restore', body: object = {}) {
  const path = ({ approve: '/api/v1/fos/studio/styles/{id}/approve', archive: '/api/v1/fos/studio/styles/{id}/archive', restore: '/api/v1/fos/studio/styles/{id}/restore' } as const)[action];
  return studio<Style>('POST', path, { path: { id }, body, what: 'Saving the style' });
}
export function rejectStyleVersion(id: string, n: number, lines: string[]) {
  return studio<Style>('POST', '/api/v1/fos/studio/styles/{id}/versions/{n}/reject', { path: { id, n }, body: { lines }, what: 'Rejecting' });
}
export function reviseStyle(id: string, body: S['StudioStyleRevise']) {
  return studio<S['StudioJobCreated']>('POST', '/api/v1/fos/studio/styles/{id}/revise', { path: { id }, body, idem: true, what: 'Sending for revision' });
}
export const skillsQuery = queryOptions({ queryKey: studioKeys.skills, queryFn: () => studio<S['StudioListSkill']>('GET', '/api/v1/fos/studio/skills', { what: 'Loading skills' }) });
export const skillQuery = (slug: string) => queryOptions({ queryKey: studioKeys.skill(slug), queryFn: () => studio<Skill>('GET', '/api/v1/fos/studio/skills/{slug}', { path: { slug }, what: 'Loading the skill' }) });
export const rulesQuery = (f: { status?: string; scope?: string } = {}) =>
  queryOptions({ queryKey: studioKeys.rules(f), queryFn: () => studio<S['StudioListRule']>('GET', '/api/v1/fos/studio/rules', { query: f, what: 'Loading rules' }) });
export function createRule(body: S['StudioRuleInput']) {
  return studio<Rule>('POST', '/api/v1/fos/studio/rules', { body, idem: true, what: 'Saving the rule' });
}
export function ruleAction(id: string, action: 'promote' | 'dismiss' | 'retire') {
  const path = ({ promote: '/api/v1/fos/studio/rules/{id}/promote', dismiss: '/api/v1/fos/studio/rules/{id}/dismiss', retire: '/api/v1/fos/studio/rules/{id}/retire' } as const)[action];
  return studio<Rule>('POST', path, { path: { id }, what: 'Saving the rule' });
}
export const assetsQuery = (f: { kind?: string; banned?: boolean } = {}) =>
  queryOptions({ queryKey: studioKeys.assets(f), queryFn: () => studio<S['StudioListAsset']>('GET', '/api/v1/fos/studio/assets', { query: { kind: f.kind, banned: f.banned === undefined ? undefined : String(f.banned) }, what: 'Loading assets' }) });
export function banAsset(id: string, body: S['StudioBanBody']) {
  return studio<Asset>('POST', '/api/v1/fos/studio/assets/{id}/ban', { path: { id }, body, what: 'Banning' });
}
export function patchAsset(id: string, body: S['StudioAssetPatch']) {
  return studio<Asset>('PATCH', '/api/v1/fos/studio/assets/{id}', { path: { id }, body, what: 'Saving the asset' });
}
export function unbanAsset(id: string) {
  return studio<Asset>('POST', '/api/v1/fos/studio/assets/{id}/unban', { path: { id }, what: 'Unbanning' });
}

// ---- calendar, tracker and posting ----

export const calendarQuery = (month: string) =>
  queryOptions({ queryKey: studioKeys.calendar(month), queryFn: () => studio<CalendarView>('GET', '/api/v1/fos/studio/calendar', { query: { month }, what: 'Loading the calendar' }) });
export function placeEntry(body: S['StudioEntryInput']) {
  return studio<Entry>('POST', '/api/v1/fos/studio/entries', { body, idem: true, what: 'Placing it' });
}
export function patchEntry(id: string, body: S['StudioEntryInput']) {
  return studio<Entry>('PATCH', '/api/v1/fos/studio/entries/{id}', { path: { id }, body, what: 'Moving it' });
}
export function removeEntry(id: string) {
  return studio<void>('DELETE', '/api/v1/fos/studio/entries/{id}', { path: { id }, what: 'Removing it' });
}
export function entriesBulk(op: 'autofill' | 'confirm' | 'discard', month: string) {
  const path = ({ autofill: '/api/v1/fos/studio/entries/autofill', confirm: '/api/v1/fos/studio/entries/confirm', discard: '/api/v1/fos/studio/entries/discard' } as const)[op];
  return studio<S['StudioEntriesResult']>('POST', path, { body: { month }, what: op === 'autofill' ? 'Autofilling' : op === 'confirm' ? 'Confirming drafts' : 'Discarding drafts' });
}
export function savePillars(days: Pillar[]) {
  return studio<unknown>('PUT', '/api/v1/fos/studio/pillars', { body: { days }, what: 'Saving pillars' });
}
export function saveTargets(t: Record<string, number>) {
  return studio<unknown>('PUT', '/api/v1/fos/studio/targets', { body: t, what: 'Saving targets' });
}
export const ideasQuery = queryOptions({ queryKey: studioKeys.ideas, queryFn: () => studio<IdeaSearch>('GET', '/api/v1/fos/studio/ideas', { query: { limit: 200 }, what: 'Loading ideas' }) });

/** Find ideas (W09-13): one query path; the answer names the index and OE's state. */
export type IdeaFilter = { q?: string; tags?: string[]; pillar?: string; unscheduled?: boolean; made?: boolean; archived?: boolean; mode?: 'keyword' | 'semantic'; limit?: number };
export const ideaSearchQuery = (f: IdeaFilter) =>
  queryOptions({
    queryKey: [...studioKeys.ideas, 'search', f] as const,
    queryFn: () => studio<IdeaSearch>('GET', '/api/v1/fos/studio/ideas', { query: { ...f }, what: 'Finding ideas' }),
  });
/** Capture an idea (W09-12): 201 with looks_like, or 409 idea_exists with the idea in detail.idea. */
export function captureIdea(body: IdeaInput) {
  return studio<IdeaCreated>('POST', '/api/v1/fos/studio/ideas', { body, idem: true, what: 'Saving the idea' });
}
/** The existing idea a 409 idea_exists names. */
export function existingIdea(e: unknown): Idea | null {
  if (!(e instanceof StudioError) || e.status !== 409 || e.code !== 'idea_exists') return null;
  const d = e.detail as { idea?: Idea } | null;
  return d?.idea ?? null;
}
export function mergeIdea(id: string, into: string) {
  return studio<IdeaMerged>('POST', '/api/v1/fos/studio/ideas/{id}/merge', { path: { id }, body: { into }, what: 'Merging the ideas' });
}
export function againIdea(id: string) {
  return studio<S['StudioIdeaAgain']>('POST', '/api/v1/fos/studio/ideas/{id}/again', { path: { id }, what: 'Making it again' });
}
export const ideaLinksQuery = (id: string) =>
  queryOptions({
    queryKey: [...studioKeys.ideas, id, 'links'] as const,
    queryFn: () => studio<S['StudioListIdeaLink']>('GET', '/api/v1/fos/studio/ideas/{id}/links', { path: { id }, what: 'Loading the links' }),
  });
/** The GladOS import runs (admin; W09-50). */
export const importsQuery = queryOptions({
  queryKey: ['studio', 'imports'] as const,
  queryFn: () => studio<S['StudioListImportRun']>('GET', '/api/v1/fos/studio/imports', { what: 'Loading the import runs' }),
});
export const importQuery = (id: string) =>
  queryOptions({
    queryKey: ['studio', 'imports', id] as const,
    queryFn: () => studio<ImportRunDetail>('GET', '/api/v1/fos/studio/imports/{id}', { path: { id }, what: 'Loading the import' }),
  });
export function patchIdea(id: string, body: S['StudioIdeaInput']) {
  return studio<Idea>('PATCH', '/api/v1/fos/studio/ideas/{id}', { path: { id }, body, what: 'Saving the idea' });
}
export function findAngles(id: string, confirm?: boolean) {
  return studio<S['StudioRunStarted']>('POST', '/api/v1/fos/studio/ideas/{id}/angles', { path: { id }, body: { confirm }, idem: true, what: 'Finding angles' });
}
export const anglesQuery = (idea: string, run: string) =>
  queryOptions({ queryKey: studioKeys.angles(idea, run), queryFn: () => studio<AngleRun>('GET', '/api/v1/fos/studio/ideas/{id}/angles/{run}', { path: { id: idea, run }, what: 'Loading angles' }) });
export function pickAngle(idea: string, run: string, angle: number) {
  return studio<AngleRun>('POST', '/api/v1/fos/studio/ideas/{id}/angles/{run}/pick', { path: { id: idea, run }, body: { angle, confirm: true }, what: 'Picking the angle' });
}
export const trackerQuery = (sheet: 'videos' | 'posts') =>
  queryOptions({ queryKey: studioKeys.tracker(sheet), queryFn: () => studio<TrackerView>('GET', '/api/v1/fos/studio/tracker', { query: { sheet }, what: 'Loading the tracker' }) });
export function patchCells(sheet: 'videos' | 'posts', cells: { row_id: string; column: string; value: unknown }[]) {
  return studio<S['StudioCellsResult']>('PATCH', '/api/v1/fos/studio/tracker/cells', { body: { sheet, cells }, what: 'Saving cells' });
}
export function createPostRun(editId: string, body: S['StudioPostRunCreate']) {
  return studio<S['StudioPostRunCreated']>('POST', '/api/v1/fos/studio/edits/{id}/post-runs', { path: { id: editId }, body, idem: true, what: 'Starting the post' });
}
export const postRunQuery = (id: string) => queryOptions({ queryKey: studioKeys.postRun(id), queryFn: () => studio<PostRun>('GET', '/api/v1/fos/studio/post-runs/{id}', { path: { id }, what: 'Loading the post' }) });
export function postRunAction(id: string, action: 'retry' | 'cancel', confirm?: boolean) {
  const path = action === 'retry' ? '/api/v1/fos/studio/post-runs/{id}/retry' : '/api/v1/fos/studio/post-runs/{id}/cancel';
  return studio<PostRun>('POST', path, { path: { id }, body: confirm ? { confirm } : undefined, what: action === 'retry' ? 'Retrying' : 'Cancelling' });
}
export function publishPreview(editId: string, platforms: string[]) {
  return studio<PublishPreview>('POST', '/api/v1/fos/studio/edits/{id}/publish/preview', { path: { id: editId }, body: { platforms }, what: 'Checking the accounts' });
}
export function publish(editId: string, body: S['StudioPublishBody']) {
  return studio<S['StudioPublishResult']>('POST', '/api/v1/fos/studio/edits/{id}/publish', { path: { id: editId }, body, idem: true, what: 'Publishing' });
}

// ---- team and settings ----

export const teamQuery = queryOptions({ queryKey: studioKeys.team, queryFn: () => studio<TeamView>('GET', '/api/v1/fos/studio/team', { what: 'Loading the team' }) });
export const settingsQuery = queryOptions({ queryKey: studioKeys.settings, queryFn: () => studio<Settings>('GET', '/api/v1/fos/studio/settings', { what: 'Loading Studio settings' }) });
export function patchSettings(body: S['StudioSettingsPatch']) {
  return studio<Settings>('PATCH', '/api/v1/fos/studio/settings', { body, what: 'Saving Studio settings' });
}

/** Approvals decided inside a dialog (SPEC §6.10, a user-started send decides its own approval). */
export function decideApproval(id: string, decision: 'approve' | 'reject', reason?: string) {
  const path = decision === 'approve' ? '/api/v1/fos/approvals/{id}/approve' : '/api/v1/fos/approvals/{id}/reject';
  return reach(() =>
    (api as unknown as Record<'POST', Caller>).POST(path.replace('{id}', encodeURIComponent(id)), {
      params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' } },
      body: decision === 'reject' ? { reason } : {},
    }),
  ).then(({ error, response }) => {
    if (!response.ok) throw toError(response.status, error, 'Deciding');
  });
}

/** A user message into a Studio thread (M05's route; a pick card posts "Picked {chip}"). */
export function postThreadMessage(threadId: string, content: string) {
  return reach(() =>
    api.POST('/api/v1/fos/threads/{id}/messages', { params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' }, path: { id: threadId } }, body: { content } }),
  ).then(({ error, response }) => {
    if (!response.ok) throw toError(response.status, error, 'Sending');
  });
}

/** Rename or archive a Studio thread (M05 PATCH /threads/:id; M05 has no hard delete). */
export function patchThread(threadId: string, body: { title?: string; archived?: boolean }) {
  return reach(() =>
    api.PATCH('/api/v1/fos/threads/{id}', { params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' }, path: { id: threadId } }, body }),
  ).then(({ error, response }) => {
    if (!response.ok) throw toError(response.status, error, 'Saving the chat');
  });
}

/** The thread's latest message seq, for the unread count (PUT /threads/:id/read). */
export const lastSeqQuery = (threadId: string) =>
  queryOptions({
    queryKey: ['threads', threadId, 'studio-last-seq'] as const,
    queryFn: async () => {
      const { data, error, response } = await reach(() =>
        api.GET('/api/v1/fos/threads/{id}/messages', { params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' }, path: { id: threadId }, query: { limit: 1 } } }),
      );
      if (!response.ok) throw toError(response.status, error, 'Loading the chat');
      const items = ((data as { items?: { seq: number }[] } | undefined)?.items ?? []).map((m) => m.seq);
      return items.length ? Math.max(...items) : 0;
    },
  });

export function linkIdeaShoot(ideaId: string, shootId: string) {
  return studio<Idea>('POST', '/api/v1/fos/studio/ideas/{id}/shoots', { path: { id: ideaId }, body: { shoot_id: shootId }, what: 'Linking the idea' });
}
export function unrejectStyleVersion(id: string, n: number) {
  return studio<Style>('POST', '/api/v1/fos/studio/styles/{id}/versions/{n}/unreject', { path: { id, n }, body: {}, what: 'Unrejecting' });
}
export function forkStyle(id: string, name: string, fromVersion: number) {
  return studio<Style>('POST', '/api/v1/fos/studio/styles/{id}/fork', { path: { id }, body: { name, from_version: fromVersion }, what: 'Forking' });
}
export function patchRule(id: string, body: S['StudioRuleInput']) {
  return studio<Rule>('PATCH', '/api/v1/fos/studio/rules/{id}', { path: { id }, body, what: 'Saving the rule' });
}
export function createAsset(body: S['StudioAssetInput']) {
  return studio<Asset>('POST', '/api/v1/fos/studio/assets', { body, idem: true, what: 'Adding the asset' });
}
/** The tracker export (§6.9) as a file: the client carries the session and workspace, then the browser saves the blob. */
export async function exportTracker(sheet: 'videos' | 'posts', format: 'csv' | 'xlsx'): Promise<Blob> {
  const { data, error, response } = await reach(() =>
    api.GET('/api/v1/fos/studio/tracker/export', { params: { header: { 'X-Workspace-ID': getWorkspaceId() ?? '' }, query: { sheet, format } as never }, parseAs: 'blob' }),
  );
  if (!response.ok) throw toError(response.status, error, 'Exporting');
  return data as unknown as Blob;
}
