import { fileURLToPath } from 'node:url';
import type { Page, Route } from '@playwright/test';
import type { components } from '../../../src/api/schema';
import type { MockApi, MockApiOptions } from '../mock-api';

/**
 * The e2e stand-in for M02 Studio (docs/founderos/openapi/studio.yaml, commit
 * 067ca1a and 4eee278): a small stateful server, plus the M05 thread routes
 * for Studio's own threads (scripted turns that call studio_* tools, the
 * approval card, receipts) and a fake worker that runs jobs like Go's W09
 * one (phases, progress, asks, the grade handoff, notes, versions, notices
 * into the job's thread). The default is a fresh install: nothing in any table, every
 * dependency following the connection state. `fixture: 'library'` loads the
 * M02-T01 fixture library (edits in all five stages, notes at times, an open
 * run with a question, a failed run, rules at every scope, shots and photos
 * over 3 shoots, one level-1 source).
 *
 * mock-api.ts calls studioMock last, so these routes win; anything else falls
 * back (to the agents mock for M05 routes, else it counts as unmocked).
 */
type S = components['schemas'];
type Json = Record<string, unknown>;

export type StudioDeps = Partial<Record<'llm' | 'google_drive' | 'miosa' | 'glassjaw' | 'zernio' | 'apify' | 'optimal_engine', string>>;
export type StudioMockOptions = {
  fixture?: 'empty' | 'library';
  /** Dependency states for GET /studio/status (default: from the connection state, llm from FOS fakes). */
  deps?: StudioDeps;
  /** The workspace event stream long-polls and sends Studio events as the fake worker moves (version.created, …). */
  liveEvents?: boolean;
  /** OptimalEngine is down: footage search answers in keyword mode. */
  oeDown?: boolean;
  /**
   * The fake worker (§6.16 scenarios). Unset: a revision lands fixed and a
   * start_edit job stays queued. `ok`: start_edit jobs run too (phases, a
   * burst of progress, v1 lands). `notes_mixed`: one revised note comes back
   * can't do. `ask`: a run asks "Use the second take of the intro?" at its
   * second phase and waits for the answer.
   */
  worker?: 'ok' | 'notes_mixed' | 'ask';
  /** The fake worker stops at each hold point (before a version lands, before a grade finishes) until the test releases it (releaseWorker). */
  holdWorker?: boolean;
  /** The Mac (the mini) can grade: a cloud edit of an ungraded shoot hands its grade to it. */
  gradeMac?: boolean;
  /** The level-1 fixture: every source is listed by shoot, date and file name only (no footage index). */
  levels?: 'files';
  /** The first post run fails at the post step (Zernio error); a retry posts once. */
  postError?: boolean;
  /** The Mac goes offline mid-job: its running job is back in Up next (after the 120 s stale window). */
  offlineMac?: boolean;
  /** No grade-capable Mac (Begin edit shows the skip-grade warning). */
  noGradeMac?: boolean;
  /** Studio settings with indexing off. */
  indexOff?: boolean;
};

export function withStudio(studio: StudioMockOptions, base: MockApiOptions = {}): MockApiOptions {
  return { ...base, studio } as MockApiOptions;
}

const API_URL = process.env.FOS_E2E_API_URL ?? 'http://127.0.0.1:8801';
const P = '/api/v1/fos/studio';
const ME = 'user-e2e';
const NOW = '2026-11-23T10:00:00Z';
const DAY = '2026-11-23';
export const STUDIO_AGENT_ID = 'agent-studio';

// ---- the fixture library (M02-T01, the Playwright loader) ----

export type StudioState = ReturnType<typeof fixtureState>;

const edit = (o: Partial<S['StudioEdit']> & Pick<S['StudioEdit'], 'id' | 'name' | 'stage'>): S['StudioEdit'] => ({
  kind: 'video', name_state: o.stage === 'approved' || o.stage === 'posted' ? 'final' : 'provisional', format: 'short-form', display_stage: { in_edit: 'in_progress', review: 'review', approved: 'finished', posted: 'posted' }[o.stage] ?? 'raw',
  progress: null, stage_changed_at: NOW, idea_id: null, style_id: 'st-talk', due_on: null, owner_user_id: ME, handoff: 'owner_only', handoff_at: null, handoff_user_id: null, set_aside: false, pillar: null,
  approved_version: null, approved_at: null, approved_by: null, created_by: ME, created_at: NOW, updated_at: NOW, duration_s: 42, latest_version: null, open_jobs: 0, open_notes: 0,
  poster_url: null, preview_url: null, shoot_ids: ['sh-austin'], ...o,
});
/** Every version plays a real 42 s clip (2 fps VP9, served by Vite from the fixtures) so the library player has a playhead. */
export const STUDIO_CLIP = '/tests/fixtures/studio/clip-42s.webm';
/** Every version's poster (a still served the same way). */
export const STUDIO_POSTER = '/tests/fixtures/studio/poster.png';
const version = (edit_id: string, number: number, o: Partial<S['StudioVersion']> = {}): S['StudioVersion'] => ({
  edit_id, number, created_at: `2026-11-${10 + number}T09:00:00Z`, duration_s: 42, job_id: null, poster_url: STUDIO_POSTER, preview_url: null, seen_at: NOW, segments: null, video_url: STUDIO_CLIP, ...o,
});
const note = (o: Partial<S['StudioNote']> & Pick<S['StudioNote'], 'id' | 'edit_id' | 'version' | 'at_ms' | 'body'>): S['StudioNote'] => ({
  status: 'open', reason: null, job_id: null, lesson: null, scope: null, author_kind: 'user', author_user_id: ME, resolved_by: null, resolved_at: null, created_at: NOW, updated_at: NOW, ...o,
});
const clip = (o: Partial<S['StudioClip']> & Pick<S['StudioClip'], 'id' | 'filename'>): S['StudioClip'] => ({
  camera: 'Sony', captured_at: NOW, captured_time: 'exact', created_at: NOW, dump_state: null, duration_ms: 20000, first_seen_at: NOW, fps: 24, has_audio: true, height: 1920, width: 1080,
  ignored: false, index_error: null, index_state: 'tagged', md5: null, media: 'video', mime: 'video/mp4', origin: 'drive', path: `Footage/${o.filename}`, position: 1, sha256: null, shoot_id: 'sh-austin',
  size_bytes: 120_000_000, source_id: 'src-drive', stable_at: null, url: null, vcodec: 'h264', ...o,
});
const shot = (i: number, shoot: string, title: string, tod: string, setting: string, type: string, caption: string): S['StudioShotHit'] & { energy: string; orientation: string } => ({
  shot_id: `shot-${shoot}-${i}`, clip_id: `clip-${shoot}-${i % 4}`, shoot_id: shoot, shoot_title: title, filename: `C00${i % 4}.MP4`, t_in_ms: (i % 5) * 4000, t_out_ms: (i % 5) * 4000 + 3500,
  thumb_url: null, caption, tags: { shot_type: [type], activity: [caption.includes('walk') ? 'walking' : 'talking'] }, time_of_day: tod, setting, transcript_snippet: null, score: 1, why: [], edl_clip: { src: `clip-${shoot}-${i % 4}`, in: 0, out: 3.5 },
  energy: 'calm', orientation: 'portrait',
});

function emptyState() {
  return {
    edits: [] as S['StudioEdit'][],
    versions: [] as S['StudioVersion'][],
    notes: [] as S['StudioNote'][],
    posts: [] as S['StudioPost'][],
    shoots: [] as S['StudioShoot'][],
    clips: [] as S['StudioClip'][],
    shots: [] as ReturnType<typeof shot>[],
    photos: [] as S['StudioPhotoHit'][],
    sources: [] as S['StudioSource'][],
    plans: [] as S['StudioDumpPlan'][],
    jobs: [] as S['StudioJob'][],
    runs: [] as S['StudioRun'][],
    workers: [] as S['StudioWorker'][],
    styles: [] as S['StudioStyle'][],
    skills: [] as S['StudioSkill'][],
    rules: [] as S['StudioRule'][],
    assets: [] as S['StudioAsset'][],
    entries: [] as S['StudioEntry'][],
    ideas: [] as S['StudioIdea'][],
    ideaLinks: [] as S['StudioIdeaLink'][],
    merges: new Map<string, { survivor: string; merged: string; notes: string; moved: S['StudioIdeaLink'][] }>(),
    imports: [] as S['StudioImportRunDetail'][],
    pillars: [] as S['StudioPillar'][],
    targets: {} as Record<string, number>,
    angleRuns: [] as (S['StudioAngleRun'] & { reads: number })[],
    postRuns: [] as (S['StudioPostRun'] & { reads: number })[],
    team: { rows: [] as S['StudioTeamRow'][], members: [] as S['StudioTeamMember'][], log: [] as S['StudioHandoff'][] },
    publishes: { hour: 0, day: 0 },
    threads: [] as StudioThread[],
    actions: [] as S['StudioAction'][],
    settings: {
      auto_wake: true, default_platforms: ['instagram', 'facebook'], export_drive_folder_id: null, index_footage: true, member_link_hosts: ['instagram.com', 'youtube.com', 'youtu.be'],
      member_posts_per_day: 20, member_posts_per_hour: 6, queue_paused: false, session_started_at: null, timezone: 'UTC', updated_at: null, updated_by: null,
    } as S['StudioSettings'],
    paused: false,
    session: { done: 0, total: 0 },
    tracker: { videos: [] as Json[], posts: [] as Json[] },
    uploads: new Map<string, { name: string; parts: number; total: number; purpose: string }>(),
    events: [] as { id: number; topic: string; type: string; subject_id: string; at: string; data: unknown; due: number }[],
    seq: 0,
  };
}

function fixtureState() {
  const s = emptyState();
  s.sources = [
    { id: 'src-drive', kind: 'drive_folder', name: 'Footage', drive_folder_id: 'drivefolder0001', files: 12, photos: 2, level: 'index', last_scan_at: NOW, state: 'active', error: null, created_at: NOW },
    { id: 'src-phone', kind: 'dump_folder', name: 'Phone dump', drive_folder_id: 'drivefolder0002', files: 3, photos: 0, level: 'files', last_scan_at: NOW, state: 'active', error: null, created_at: NOW },
  ];
  const shoot = (id: string, title: string, shot_on: string, graded: boolean | null, source = 'src-drive'): S['StudioShoot'] => ({
    id, title, shot_on, graded, assignee_user_id: null, brief: null, camera: 'Sony', clip_count: 4, created_at: NOW, dump_plan_id: null, edit_count: 0, ignored: false, pillar: null, poster_url: null, source_id: source, updated_at: NOW,
  });
  s.shoots = [shoot('sh-austin', 'Austin Nov 19', '2026-11-19', false), shoot('sh-lisbon', 'Lisbon', '2026-11-02', true), shoot('sh-office', 'Office', '2026-11-20', null, 'src-phone')];
  for (const sh of s.shoots) for (let i = 0; i < 4; i++) s.clips.push(clip({ id: `clip-${sh.id}-${i}`, filename: `C00${i}.MP4`, shoot_id: sh.id, source_id: sh.source_id ?? 'src-drive' }));
  s.clips.push(clip({ id: 'clip-dump-1', filename: 'IMG_0001.MOV', shoot_id: null, dump_state: 'waiting', source_id: 'src-phone', stable_at: NOW }));
  s.clips.push(clip({ id: 'clip-dump-2', filename: 'IMG_0002.MOV', shoot_id: null, dump_state: 'waiting', source_id: 'src-phone', stable_at: NOW }));
  const tods = ['night', 'night', 'golden hour', 'morning', 'night', 'sunset'];
  const types = ['wide', 'close-up', 'wide', 'medium', 'wide', 'drone'];
  for (let i = 0; i < 12; i++) s.shots.push(shot(i, 'sh-austin', 'Austin Nov 19', tods[i % 6]!, 'outdoor', types[i % 6]!, i % 2 === 0 ? 'Ada walking down Congress' : 'Ada talking to camera on 6th street'));
  for (let i = 0; i < 6; i++) s.shots.push(shot(i, 'sh-lisbon', 'Lisbon', 'morning', i % 2 ? 'indoor' : 'outdoor', 'medium', 'Tram passing in Alfama'));
  s.photos = [{ photo_id: 'ph-1', clip_id: 'clip-ph-1', caption: 'Austin skyline at night', score: 1, tags: { setting: ['outdoor'] }, thumb_url: null }];

  s.edits = [
    edit({ id: 'e-austin', name: 'Austin reel', stage: 'review', latest_version: 3, open_notes: 2, due_on: DAY, shoot_ids: ['sh-austin'] }),
    edit({ id: 'e-austin-teaser', name: 'Austin teaser', stage: 'review', latest_version: 1, shoot_ids: ['sh-austin'] }),
    edit({ id: 'e-cutting', name: 'Office tour', stage: 'in_edit', latest_version: null, open_jobs: 1, progress: 0.4, shoot_ids: ['sh-office'] }),
    edit({ id: 'e-ready', name: 'Launch day', stage: 'approved', latest_version: 2, approved_version: 2, shoot_ids: ['sh-lisbon'] }),
    edit({ id: 'e-posted', name: 'Lisbon trams', stage: 'posted', latest_version: 1, shoot_ids: ['sh-lisbon'] }),
  ];
  s.versions = [
    version('e-austin', 1), version('e-austin', 2), version('e-austin', 3, { seen_at: null }),
    version('e-austin-teaser', 1), version('e-ready', 1), version('e-ready', 2), version('e-posted', 1),
  ];
  s.notes = [
    note({ id: 'n-1', edit_id: 'e-austin', version: 3, at_ms: 4000, body: 'The hook drags, cut the first pause' }),
    note({ id: 'n-2', edit_id: 'e-austin', version: 3, at_ms: 21000, body: 'Swap this B-roll' }),
    note({ id: 'n-0', edit_id: 'e-austin', version: 2, at_ms: 9000, body: 'Louder music', status: 'fixed' }),
  ];
  s.posts = [{ id: 'post-1', edit_id: 'e-posted', platform: 'instagram', account: 'main', post_type: 'main', url: 'https://instagram.com/p/lisbon', posted_on: '2026-11-15', views: 1200, views_at: NOW, cta: null, notes: null, source: 'hand', zernio_post_id: null, created_by: ME, created_at: NOW }];

  s.workers = [worker('w-mac', 'the mini', 'mac', 'idle', { computer_id: 'cmp-mac', caps: ['edit', 'render'], can_grade: false }), worker('w-cloud', 'Studio worker 2', 'cloud', 'busy', { computer_id: 'cmp-cloud', cents_per_hour: 120, bundle_version: 'fake-974cc95', fake: true, current_job_id: 'j-office' })];
  s.jobs = [
    job({ id: 'j-office', kind: 'start_edit', status: 'running', edit_id: 'e-cutting', edit_name: 'Office tour', taken_by_worker_id: 'w-cloud', position: 1 }),
    job({ id: 'j-next-1', kind: 'rerender', status: 'queued', edit_id: 'e-posted', edit_name: 'Lisbon trams', position: 2 }),
    job({ id: 'j-next-2', kind: 'rerender', status: 'queued', edit_id: 'e-ready', edit_name: 'Launch day', position: 3 }),
    job({ id: 'j-wait', kind: 'grade', status: 'queued', edit_id: 'e-cutting', edit_name: 'Office tour grade', position: 4, waiting_reason: 'Waiting for a Mac that can grade (none online)' }),
    job({ id: 'j-failed', kind: 'revise', status: 'failed', edit_id: 'e-posted', edit_name: 'Lisbon trams', reason: 'ffmpeg exited 1: no space left on device', finished_at: NOW, position: 0 }),
  ];
  s.runs = [run({ id: 'r-office', job_id: 'j-office', edit_id: 'e-cutting', worker_id: 'w-cloud', label: 'Office tour', phase: 'Rendering', phase_index: 3, phase_count: 5, unit: 'frames', done: 1200, total: 2400, pct: 0.5, question: 'Use the second take of the intro?', segments: [240, 360, 300, 420, 360, 360, 360].map((frames) => ({ frames, poster_url: STUDIO_POSTER })) })];
  s.session = { done: 2, total: 5 };

  s.styles = [
    style('st-talk', 'Talking head', 'ready', {
      family: 'talking-head', variant: 'A', imported: true, approved_at: NOW, version: 2, poster_url: STUDIO_POSTER, demo_edit_id: 'e-ready',
      versions: [
        styleVersion(1, { rejected: true, rejected_at: NOW, reject_lines: ['Captions too big'], poster_url: STUDIO_POSTER }),
        styleVersion(2, { approved_at: NOW, poster_url: STUDIO_POSTER, loop_url: STUDIO_CLIP, picker_url: STUDIO_CLIP, demo_url: STUDIO_CLIP, skill_version: 'a1b2c3d4e5f6', gate_report: { gates: [{ name: 'pace', ok: true }] } }),
      ],
      sources: [{ id: 'src-1', style_id: 'st-talk', kind: 'upload', url: null, edit_id: null, upload_id: null, state: 'fetched', duration_s: 30, error: null, created_at: NOW, in_s: null, out_s: null, sha256: null, version_added: 1, analysis: null, media_url: null, linked: true }],
    }),
    style('st-punchy', 'Talking head punchy', 'review', { family: 'talking-head', variant: 'B', imported: true, forked_from: { style_id: 'st-talk', version: 2, name: 'Talking head' } }),
    style('st-new', 'Night vlog', 'review', { demo_edit_id: 'e-austin-teaser', versions: [styleVersion(1, { demo_edit_id: 'e-austin-teaser' })] }),
  ];
  s.imports = [{ id: 'imp-1', source: 'glados', mode: 'apply', counts: { styles: { new: 2, update: 0, same: 0 }, assets: { new: 2, update: 0, same: 0 } }, started_at: NOW, finished_at: NOW, source_sha256: '0'.repeat(64), options: {}, report: null }];
  s.skills = [
    { slug: 'captions', name: 'Captions', description: 'Small sentence-case captions', version: 'a1b2c3d4e5f6', used_by: 1, synced_at: NOW, removed_at: null, origin: 'worker', body: '# Captions\nSmall sentence-case captions.', versions: [{ version: 'a1b2c3d4e5f6', first_seen_at: NOW }] },
    { slug: 'cuts', name: 'Dialogue cuts', description: 'Zero dead space', version: '0f9e8d7c6b5a', used_by: 2, synced_at: NOW, removed_at: null, origin: 'import', body: '# Cuts', versions: [] },
  ];
  s.rules = [
    rule('rl-1', 'universal', 'Never put captions over my face', 'active'),
    rule('rl-2', 'style', 'Cut on the beat', 'active', { style_id: 'st-talk' }),
    rule('rl-3', 'edit', 'Keep the intro under 2 s', 'active', { edit_id: 'e-austin' }),
    rule('rl-4', 'skill', 'Captions in sentence case', 'active', { skill_slug: 'captions' }),
    rule('rl-5', 'universal', 'No whoosh sounds', 'suggested', { seen_count: 2 }),
    rule('rl-6', 'universal', 'Captions under 2 lines', 'active', { kind: 'check', check: { metric: 'caption_lines', max: 2 }, fired_count: 3, history: [{ action: 'edited', actor: ME, at: NOW, before: { body: 'Captions under 3 lines' }, after: { body: 'Captions under 2 lines' } }] }),
    rule('rl-7', 'style', 'Captions too big', 'active', { style_id: 'st-talk', source: 'reject', origin: { style_id: 'st-talk', version: 1, name: 'Talking head' } }),
  ];
  s.assets = [
    asset({ id: 'as-1', kind: 'music', name: 'Lo-fi bed', tags: ['lofi'], size_bytes: 3_000_000, mime: 'audio/mpeg', used_count: 3, license: 'Brody: licensed (paid)', source: 'drop', source_url: 'https://artlist.io/song/lofi-bed', duration_s: 94, used_in: ['e-austin'] }),
    asset({ id: 'as-2', kind: 'sfx', name: 'Whoosh 3', tags: ['whoosh'], size_bytes: 40_000, mime: 'audio/wav', used_count: 1, duration_s: 1.2 }),
  ];
  s.ideas = [idea('id-1', 'Night routine in Austin'), idea('id-2', 'Why I left the agency')];
  s.entries = [entry('en-1', '2026-11-25', 1, 'Launch day', { edit_id: 'en-edit' as never }), entry('en-2', '2026-11-25', 2, 'Night routine in Austin', { idea_id: 'id-1' })].map((e) => ({ ...e, edit_id: e.edit_id === ('en-edit' as never) ? 'e-ready' : e.edit_id }));
  s.pillars = [{ weekday: 0, name: 'Build in public', colour_token: 'chart-1', feed: true }, { weekday: 2, name: 'Tutorials', colour_token: 'chart-3', feed: true }];
  s.targets = { instagram: 5 };
  s.team = {
    members: [{ user_id: 'user-mia', name: 'Mia Editor', role: 'member', active_jobs: 1 }],
    rows: [
      { edit_id: null, shoot_id: 'sh-lisbon', name: 'Lisbon', member: 'Mia Editor', state: 'passed', since: NOW, version: null },
      { edit_id: 'e-austin-teaser', shoot_id: null, name: 'Austin teaser', member: 'Mia Editor', state: 'with_reviewer', since: NOW, version: 1 },
      { edit_id: 'e-ready', shoot_id: null, name: 'Launch day', member: 'Mia Editor', state: 'ready_to_post', since: NOW, version: 2 },
    ],
    log: [{ id: 1, action: 'passed', actor_user_id: ME, created_at: NOW, edit_id: null, shoot_id: 'sh-lisbon', note: null, version: null }],
  };
  s.tracker = {
    videos: s.edits.map((e) => ({ id: e.id, name: e.name, stage: e.display_stage, notes: '', cta: '' })),
    posts: s.posts.map((p) => ({ id: p.id, platform: p.platform, url: p.url ?? '', views: p.views ?? '' })),
  };
  return s;
}

function worker(id: string, name: string, kind: 'mac' | 'cloud', state: string, o: Partial<S['StudioWorker']> = {}): S['StudioWorker'] {
  return {
    id, name, kind, state, computer_id: `cmp-${id}`, computer_kind: kind === 'mac' ? 'own_machine' : 'miosa_sandbox', status: state === 'offline' ? 'offline' : 'running', online: state !== 'offline', last_seen_at: NOW,
    auto_off_since: null, behind: false, boot_log: null, bundle_version: '974cc95-1', can_grade: false, caps: ['edit', 'render'], cents_per_hour: kind === 'mac' ? null : null, created_at: NOW, current_job_id: null, device: kind === 'cloud' ? 'cloud' : null,
    enabled: true, fake: false, idle_since: null, idle_stop_min: 15, missing_caps: [], paused: false, preset_id: null, rate_text: kind === 'mac' ? 'Your Mac, no FounderOS charge' : 'Rate not given', ready_at: NOW,
    self_check: { ok: true, failing: [], version: '974cc95', at: NOW }, setup_step: 7, size: kind === 'cloud' ? 'medium' : null, takes_work: true, wake: null, ...o,
  };
}
function job(o: Partial<S['StudioJob']> & Pick<S['StudioJob'], 'id' | 'kind' | 'status'>): S['StudioJob'] {
  return {
    approval_id: null, ask: null, cancel_requested: false, claimed_at: NOW, clip_id: null, created_at: NOW, edit_id: null, edit_name: null, finished_at: null, hold: null, idea_id: null, parent_job_id: null,
    payload: { graded: false, note_ids: [], shoot_ids: [], shots: [], skip_grade: false, test_footage: null }, position: 1, reason: null, ref: 1, requested_by_id: ME, requested_by_kind: 'user', reservation_id: null,
    skills: [], status_line: null, style_id: null, style_version: null, taken_by_worker_id: null, thread_id: null, waiting_reason: null, worker_id: null, ...o,
  };
}
function run(o: Partial<S['StudioRun']> & Pick<S['StudioRun'], 'id'>): S['StudioRun'] {
  return {
    answer: null, answered_at: null, answered_by: null, done: null, edit_id: null, error: null, eta_s: null, finished_at: null, format: 'short-form', job_id: null, kind: 'start_edit', label: 'Run', message: '', origin: 'job',
    outcome: null, pct: null, phase: 'Cutting', phase_count: 5, phase_index: 1, question: null, samples: [], segments: [], started_at: NOW, steps: [], total: null, unit: null, updated_at: NOW, worker_id: null, ...o,
  };
}
function style(id: string, name: string, status: string, o: Partial<S['StudioStyle']> = {}): S['StudioStyle'] {
  return {
    id, name, status, slug: id, approved_at: null, approved_by: null, aspect: '9:16', created_at: NOW, demo_edit_id: null, description: '', format: 'short-form', gate_report: null, graded: false, inspiration: [],
    loop_url: null, name_set_by: 'user', notes: '', picker_url: null, position: 0, poster_url: null, purpose: 'Fast talking-head reels', skills: [{ slug: 'captions', version: 'a1b2c3d4e5f6' }], sources: [],
    test_footage: 'talking', thumb_url: null, train_worker_id: null, updated_at: NOW, version: 1, versions: [], family: null, variant: null, forked_from: null, skill_branch: null,
    promoted_at: null, promote_note: null, archived_at: null, imported: false, ...o,
  };
}
/** The fingerprint's normalization (Go's NormalizeIdeaText): lowercase, letters, digits and single spaces. */
export function ideaPrint(title: string, hook: string): string {
  const n = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, '').replace(/\s+/g, ' ').trim();
  return `${n(title)}\n${n(hook)}`;
}
/** A stand-in for pg_trgm's similarity: shared trigrams over all trigrams. */
export function titleSimilarity(a: string, b: string): number {
  const grams = (x: string) => {
    const out = new Set<string>();
    for (const w of x.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').split(/\s+/).filter(Boolean)) {
      const p = `  ${w} `;
      for (let i = 0; i + 3 <= p.length; i++) out.add(p.slice(i, i + 3));
    }
    return out;
  };
  const A = grams(a);
  const B = grams(b);
  let both = 0;
  A.forEach((g) => B.has(g) && both++);
  return A.size + B.size - both ? both / (A.size + B.size - both) : 0;
}
export function styleVersion(number: number, o: Partial<S['StudioStyleVersion']> = {}): S['StudioStyleVersion'] {
  return {
    number, created_at: NOW, demo_edit_id: null, gate_report: null, reject_lines: [], rejected: false, poster_url: null, loop_url: null, picker_url: null, demo_url: null, demo_linked: false,
    skill_version: null, rejected_at: null, approved_at: null, ...o,
  };
}
export function asset(o: Partial<S['StudioAsset']> & Pick<S['StudioAsset'], 'id' | 'kind' | 'name'>): S['StudioAsset'] {
  return {
    tags: [], size_bytes: 1000, mime: null, banned: false, banned_at: null, ban_reason: null, used_count: 0, last_used_at: null, created_at: NOW, url: null, license: null, source: null, source_url: null,
    md5: null, duration_s: null, width: null, height: null, alpha: null, blend: null, preview_url: null, ban_rule_id: null, state: 'active', used_in: [], linked: false, ...o,
  };
}
function rule(id: string, scope: string, body: string, status: string, o: Partial<S['StudioRule']> = {}): S['StudioRule'] {
  return {
    id, scope, body, status, category: 'captions', created_at: NOW, created_by: ME, edit_id: null, evidence: [], hard: false, kind: 'prose', seen_count: 0, skill_slug: null, source: 'manual', style_id: null, updated_at: NOW, why: null,
    check: null, fired_count: 0, suggested: null, origin: null, history: [{ action: 'created', actor: ME, at: NOW, before: null, after: { body } }], ...o,
  };
}
export function idea(id: string, title: string, o: Partial<S['StudioIdea']> = {}): S['StudioIdea'] {
  return {
    id, title, archived: false, body: '', created_at: NOW, cta: '', day: null, edit_id: null, footage_url: '', format: '', hook: '', length_s: null, notes: '', pillar: null, platforms: ['instagram'], shoot_ids: [], tam: '', type: 'main', updated_at: NOW,
    tags: [], source: 'manual', captured_from: null, merged_into: null, used_count: 0, last_used_at: null, archived_at: null, made: false, ...o,
  };
}
function entry(id: string, day: string, position: number, title: string, o: Partial<S['StudioEntry']> = {}): S['StudioEntry'] {
  return { id, day, position, title, created_at: NOW, draft: false, edit_id: null, idea_id: null, platforms: ['instagram'], poster_url: null, time: null, ...o };
}

// ---- studio threads (M05 shapes) ----

type Msg = Json & { id: string; thread_id: string; seq: number; role: string; parts: Json[]; content: string; status: string };
type StudioThread = { player?: S['StudioPlayerBody'] | null; id: string; title: string; subject: S['StudioRef'] | null; messages: Msg[]; events: { id: string; event: string; data: unknown; due: number }[]; seq: number; n: number; unread: number; archived: boolean };
const AGENT = { id: STUDIO_AGENT_ID, slug: 'studio', name: 'Studio', state: 'active', builtin_key: 'studio' };

export async function studioMock(page: Page, api: MockApi, opts: MockApiOptions & { studio?: StudioMockOptions }, connState: string) {
  const o = opts.studio ?? {};
  const s = o.fixture === 'library' ? fixtureState() : emptyState();
  if (o.indexOff) s.settings.index_footage = false;
  if (o.levels === 'files') s.sources.forEach((x) => (x.level = 'files'));
  if (o.gradeMac) s.workers.filter((w) => w.kind === 'mac').forEach((w) => Object.assign(w, { can_grade: true, caps: ['edit', 'render', 'grade'] }));
  if (o.offlineMac) {
    s.workers = s.workers.map((w) => (w.kind === 'mac' ? { ...w, state: 'offline', status: 'offline', online: false, last_seen_at: new Date(Date.now() - 3 * 60_000).toISOString() } : w));
  }
  let ids = 100;
  const id = (p: string) => `${p}-${++ids}`;
  const now = () => new Date().toISOString();
  const llmState = () => (api.state.fakes?.includes('llm') ? 'key_saved' : connState === 'not_set_up' ? 'not_set_up' : connState);
  const dep = (k: keyof StudioDeps) => o.deps?.[k] ?? (k === 'llm' ? llmState() : api.state.fakes?.includes(k === 'optimal_engine' ? 'oe' : k === 'google_drive' ? 'drive' : k) ? 'key_saved' : connState);

  const json = (r: Route, body: unknown, status = 200) => r.fulfill({ status, headers: { ...cors(r), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const fail = (r: Route, status: number, code: string, message: string, detail?: unknown) =>
    json(r, { error: { code, message, ref: `fos_e2e_${code}`, ...(detail !== undefined ? { detail } : {}) } }, status);
  const list = <T>(items: T[]) => ({ items, next_cursor: null });

  /** A studio topic event for the live stream (liveEvents). */
  const event = (type: string, subject: string, summary = type) => {
    s.events.push({ id: ++s.seq, topic: 'studio', type, subject_id: subject, at: now(), data: { subject_id: subject, summary, type }, due: Date.now() });
  };

  // ---- views ----
  const editView = (e: S['StudioEdit']): S['StudioEdit'] => {
    const vs = s.versions.filter((v) => v.edit_id === e.id);
    const latest = vs.length ? Math.max(...vs.map((v) => v.number)) : null;
    const open = s.notes.filter((n) => n.edit_id === e.id && n.version === latest && ['open', 'sent', 'fixing', 'cant_do'].includes(n.status)).length;
    return { ...e, latest_version: latest, open_notes: open, display_stage: s.jobs.some((j) => j.edit_id === e.id && ['queued', 'running'].includes(j.status)) && e.stage !== 'approved' && e.stage !== 'posted' ? 'in_progress' : { in_edit: 'in_progress', review: 'review', approved: 'finished', posted: 'posted' }[e.stage] ?? 'raw' };
  };
  const detail = (e: S['StudioEdit']): S['StudioEditDetail'] => ({
    edit: editView(e),
    versions: s.versions.filter((v) => v.edit_id === e.id).sort((a, b) => a.number - b.number),
    notes: s.notes.filter((n) => n.edit_id === e.id),
    handoff: null,
    posts: s.posts.filter((p) => p.edit_id === e.id),
    jobs: s.jobs.filter((j) => j.edit_id === e.id),
    post_run: s.postRuns.find((p) => p.edit_id === e.id) ?? null,
    chats: s.threads.filter((t) => t.subject?.id === e.id).map((t) => ({ thread_id: t.id, title: t.title, as_subject: true, last_at: NOW })),
  });
  const snapshot = (ref: S['StudioRef']): { exists: boolean; snapshot: unknown } => {
    if (ref.kind === 'edit') {
      const e = s.edits.find((x) => x.id === ref.id);
      return e ? { exists: true, snapshot: editView(e) } : { exists: false, snapshot: null };
    }
    if (ref.kind === 'run') {
      const r = s.runs.find((x) => x.id === ref.id);
      return r ? { exists: true, snapshot: r } : { exists: false, snapshot: null };
    }
    if (ref.kind === 'shot') {
      const h = s.shots.find((x) => x.shot_id === ref.id);
      return h ? { exists: true, snapshot: h } : { exists: false, snapshot: null };
    }
    if (ref.kind === 'style') {
      const st = s.styles.find((x) => x.id === ref.id);
      return st ? { exists: true, snapshot: st } : { exists: false, snapshot: null };
    }
    if (ref.kind === 'shoot') {
      const h = s.shoots.find((x) => x.id === ref.id);
      return h ? { exists: true, snapshot: { name: h.title, ...h } } : { exists: false, snapshot: null };
    }
    return { exists: true, snapshot: null };
  };
  const editCard = (e: S['StudioEdit']) => ({ kind: 'edit', ref: { kind: 'edit', id: e.id, version: editView(e).latest_version }, snapshot: editView(e), versions: s.versions.filter((v) => v.edit_id === e.id), open_notes: [], latest_run: null, posts: s.posts.filter((p) => p.edit_id === e.id) });
  const hit = (e: S['StudioEdit']): S['StudioEditSearchItem'] => {
    const v = editView(e);
    return { id: e.id, kind: 'edit', name: e.name, stage: v.display_stage, poster_url: null, preview_url: null, version: v.latest_version, open_notes: v.open_notes, due_on: e.due_on, score: 1, why: [`stage ${v.display_stage}`] };
  };
  const searchShots = (q: URLSearchParams) => {
    const words = (q.get('q') ?? '').toLowerCase().split(/[\s,]+/).filter((w) => w && !['of', 'me', 'shots', 'shot', 'a', 'the', 'in'].includes(w));
    return s.shots.filter((h) => {
      for (const f of ['time_of_day', 'setting', 'energy', 'orientation'] as const) if (q.get(f) && (h as Json)[f] !== q.get(f)) return false;
      if (q.get('shot_type') && !(h.tags.shot_type ?? []).includes(q.get('shot_type')!)) return false;
      if (q.get('shoot_id') && h.shoot_id !== q.get('shoot_id')) return false;
      const text = `${h.caption} ${h.time_of_day} ${h.setting} ${(h.tags.shot_type ?? []).join(' ')} ${h.shoot_title}`.toLowerCase();
      return words.every((w) => text.includes(w.replace(/s$/, '')));
    });
  };

  // ---- the fake worker (§6.16): runs with phases, job streams, holds, questions, thread notices ----
  /** Per-job stream events (GET /jobs/:id/stream), ids increasing across jobs like Go's run bus. */
  let jseq = 0;
  const jobEvents = new Map<string, { id: number; event: string; data: unknown }[]>();
  const pushJob = (jobId: string, ev: string, data: unknown) => {
    const list = jobEvents.get(jobId) ?? [];
    list.push({ id: ++jseq, event: ev, data });
    jobEvents.set(jobId, list);
  };
  const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
  /** Hold points (holdWorker): each waits for one release; a release that comes first is kept as a credit. */
  const holders: (() => void)[] = [];
  let credits = 0;
  const hold = async () => {
    if (!o.holdWorker) return;
    if (credits > 0) {
      credits--;
      return;
    }
    await new Promise<void>((res) => holders.push(res));
  };
  const releaseWorker = () => {
    const next = holders.shift();
    if (next) next();
    else credits++;
  };
  /** Runs waiting on an answer (worker `ask`), by run id. */
  const answered = new Map<string, () => void>();
  /** A system message with one card into the thread that started the job (Go's notices.go). */
  const notice = (threadId: string | null | undefined, text: string, tool: string, card: Json | null) => {
    const t = threadId ? s.threads.find((x) => x.id === threadId) : null;
    if (!t) return;
    addMsg(t, { role: 'system', content: text, parts: [{ type: 'tool', tool, status: 'ok', summary: text, card }] });
    t.unread++;
  };
  const ask = async (j: S['StudioJob'], rn: S['StudioRun'], question: string) => {
    Object.assign(rn, { question, answer: null, answered_at: null, answered_by: null, updated_at: now() });
    pushJob(j.id, 'question', { text: question });
    event('run.question', rn.id, `A run asks: ${question}`);
    notice(j.thread_id, `${rn.label} asks: ${question}`, 'studio_answer_run', { kind: 'question', ref: { kind: 'run', id: rn.id }, question });
    await new Promise<void>((res) => answered.set(rn.id, res));
  };
  const PHASES = ['Cutting', 'Captions', 'Rendering', 'Uploading', 'Finishing'];
  /**
   * One job on a fake worker: claimed, five phases (Rendering reports a burst
   * of 40 progress updates at once), an optional question, then the hold
   * point, then `land` (the version) and the outcome.
   */
  const runJob = async (j: S['StudioJob'], rn: S['StudioRun'], w: S['StudioWorker'] | undefined, land: () => void, before?: () => void) => {
    await sleep(300);
    Object.assign(j, { status: 'running', taken_by_worker_id: w?.id ?? null, claimed_at: now() });
    if (w) Object.assign(w, { state: 'busy', current_job_id: j.id });
    pushJob(j.id, 'status', { status: 'running', hold: null, waiting_reason: null });
    event('job.claimed', j.id);
    for (let i = 0; i < PHASES.length; i++) {
      const phase = PHASES[i]!;
      Object.assign(rn, { phase, phase_index: i + 1, phase_count: PHASES.length, unit: null, done: null, total: null, pct: null, updated_at: now() });
      pushJob(j.id, 'step', { phase, phase_index: i + 1, phase_count: PHASES.length });
      if (phase === 'Rendering') {
        for (let k = 1; k <= 40; k++) {
          Object.assign(rn, { unit: 'frames', done: k * 60, total: 2400, pct: k / 40 });
          pushJob(j.id, 'progress', { phase, unit: 'frames', done: k * 60, total: 2400, pct: k / 40, eta_s: null, message: '' });
        }
      }
      if (i === 1 && o.worker === 'ask') await ask(j, rn, 'Use the second take of the intro?');
      await sleep(350);
    }
    before?.();
    await hold();
    land();
    Object.assign(j, { status: 'done', finished_at: now() });
    Object.assign(rn, { outcome: 'done', finished_at: now(), pct: 1 });
    if (w) Object.assign(w, { state: 'idle', current_job_id: null });
    pushJob(j.id, 'outcome', { outcome: 'done', error: null });
    event('job.finished', j.id);
  };
  /** A version lands: the edit goes to Review, the starting thread hears "{video} v{n} is ready to review". */
  const landVersion = (e: S['StudioEdit'], j: S['StudioJob']) => {
    const n = Math.max(0, ...s.versions.filter((v) => v.edit_id === e.id).map((v) => v.number)) + 1;
    s.versions.push(version(e.id, n, { created_at: now(), seen_at: null, job_id: j.id }));
    e.stage = 'review';
    event('version.created', e.id, `${e.name} v${n} is ready to review`);
    notice(j.thread_id, `${e.name} v${n} is ready to review`, 'studio_get_edit', editCard(e));
  };
  const newRun = (j: S['StudioJob'], e: S['StudioEdit'], w: S['StudioWorker'] | undefined) => {
    const rn = run({ id: id('run'), job_id: j.id, edit_id: e.id, worker_id: w?.id ?? null, label: j.edit_name ?? e.name, kind: j.kind, phase: 'Queued', phase_index: 1, phase_count: PHASES.length });
    s.runs.push(rn);
    return rn;
  };
  /** A revision: its notes go fixing just before the hold point, then fixed (or one can't do with notes_mixed) as the version lands. */
  const workerRevision = (e: S['StudioEdit'], j: S['StudioJob']) => {
    const w = s.workers.find((x) => x.id === j.worker_id) ?? s.workers.find((x) => x.kind === 'mac' && x.state !== 'offline');
    const rn = newRun(j, e, w);
    const sent = () => s.notes.filter((n) => n.edit_id === e.id && (n.job_id === j.id || n.status === 'fixing'));
    void runJob(
      j,
      rn,
      w,
      () => {
        const list = sent();
        list.forEach((n, i) => {
          if (o.worker === 'notes_mixed' && i === list.length - 1) Object.assign(n, { status: 'cant_do', reason: 'That B-roll is not in the footage' });
          else Object.assign(n, { status: 'fixed' });
        });
        landVersion(e, j);
      },
      () => {
        sent().forEach((n) => Object.assign(n, { status: 'fixing' }));
        event('note.status', e.id);
      },
    );
  };
  /** A start_edit on the fake worker (worker set): v1 lands. */
  const workerStart = (e: S['StudioEdit'], j: S['StudioJob']) => {
    const w = s.workers.find((x) => x.id === j.worker_id);
    const rn = s.runs.find((x) => x.job_id === j.id) ?? newRun(j, e, w);
    void runJob(j, rn, w, () => landVersion(e, j));
  };
  /**
   * The grade handoff (W05): the cloud worker claims, asks for a grade, and
   * holds; the grade job runs on the Mac that can grade (job.tgz up,
   * graded.tgz down) and finishes at a hold point; the parent resumes and v1
   * lands.
   */
  const workerGrade = async (e: S['StudioEdit'], parent: S['StudioJob'], cloud: S['StudioWorker'], mac: S['StudioWorker']) => {
    const rn = newRun(parent, e, cloud);
    await sleep(300);
    Object.assign(parent, { status: 'running', taken_by_worker_id: cloud.id, claimed_at: now() });
    Object.assign(cloud, { state: 'busy', current_job_id: parent.id });
    Object.assign(rn, { phase: 'Checking footage', phase_index: 1 });
    event('job.claimed', parent.id);
    await sleep(300);
    const g = job({ id: id('job'), kind: 'grade', status: 'running', edit_id: e.id, edit_name: `${e.name} grade`, parent_job_id: parent.id, taken_by_worker_id: mac.id, worker_id: mac.id, position: 0, claimed_at: now() });
    s.jobs.push(g);
    const gr = run({ id: id('run'), job_id: g.id, edit_id: e.id, worker_id: mac.id, label: g.edit_name!, kind: 'grade', phase: 'Grading', phase_index: 2, phase_count: 3 });
    s.runs.push(gr);
    Object.assign(mac, { state: 'busy', current_job_id: g.id });
    Object.assign(parent, { hold: 'grade', waiting_reason: `Waiting for the colour grade on ${mac.name}` });
    event('job.grade', parent.id, `${e.name} waits for its grade on ${mac.name}`);
    await hold();
    Object.assign(g, { status: 'done', finished_at: now() });
    Object.assign(gr, { outcome: 'done', finished_at: now(), phase: 'Sending back', phase_index: 3 });
    Object.assign(mac, { state: 'idle', current_job_id: null });
    Object.assign(parent, { hold: null, waiting_reason: null, payload: { ...parent.payload, graded: true } });
    s.shoots.filter((x) => e.shoot_ids.includes(x.id)).forEach((x) => (x.graded = true));
    event('job.finished', g.id, `${e.name} graded`);
    await runJob(parent, rn, cloud, () => landVersion(e, parent));
  };

  // ---- actions (POST /actions: the user's own action, or a read command) ----
  const actionRow = (tool: string, args: Json, via: string, threadId: string | null, ok: boolean, undo: boolean, summary: string): S['StudioAction'] => {
    const a: S['StudioAction'] = {
      id: id('act'), tool, args, via, thread_id: threadId, actor_user_id: ME, approval_id: null, created_at: now(), error: null, message_id: null, ok, result: { summary }, run_id: null, targets: [],
      undo: undo ? { tool } : null, undo_action_id: null, undo_until: undo ? new Date(Date.now() + 10 * 60_000).toISOString() : null, undone_at: null, undone_by: null,
    };
    s.actions.push(a);
    return a;
  };
  const receipt = (threadId: string | null, a: S['StudioAction'], summary: string, card?: Json) => {
    const t = threadId ? s.threads.find((x) => x.id === threadId) : null;
    if (!t) return null;
    const m = addMsg(t, { role: 'receipt', content: summary, parts: [{ type: 'receipt', action_id: a.id, tool: a.tool, ok: a.ok, summary, undo_until: a.undo_until }, ...(card ? [{ type: 'tool', tool: a.tool, status: 'ok', summary, card }] : [])] });
    return m.id;
  };
  const targetEdit = (args: Json, threadId: string | null) => {
    const eid = (args.edit as string | undefined) ?? (threadId ? s.threads.find((t) => t.id === threadId)?.subject?.id : undefined);
    return s.edits.find((e) => e.id === eid);
  };
  const doTool = (tool: string, args: Json, via: string, threadId: string | null): { status: number; body: unknown } => {
    const e = targetEdit(args, threadId);
    const ok = (summary: string, undo = false, card?: Json) => {
      const a = actionRow(tool, args, via, threadId, true, undo, summary);
      const rid = receipt(threadId, a, summary, card);
      event('action.done', a.id, summary);
      return { status: 201, body: { action: a, receipt_message_id: rid } };
    };
    const refuse = (status: number, code: string, message: string) => ({ status, body: { error: { code, message } } });
    switch (tool) {
      case 'studio_search_edits': {
        const stage = (Array.isArray(args.stage) ? args.stage : [args.stage]).filter(Boolean) as string[];
        const items = s.edits.filter((x) => !stage.length || stage.includes(editView(x).display_stage)).filter((x) => !args.q || x.name.toLowerCase().includes(String(args.q).toLowerCase())).map(hit);
        return readCard(threadId, tool, { kind: 'edit_list', filter: { stage }, items, more: false }, `${items.length} videos.`);
      }
      case 'studio_search_footage': {
        const q = new URLSearchParams();
        if (args.q) q.set('q', String(args.q));
        const items = searchShots(q);
        return readCard(threadId, tool, { kind: 'shots', items, mode: o.oeDown ? 'keyword' : 'hybrid', suggested: [] }, `${items.length} shots.`);
      }
      case 'studio_list_files':
        return e ? readCard(threadId, tool, { kind: 'files', ref: { kind: 'edit', id: e.id }, versions: s.versions.filter((v) => v.edit_id === e.id), clips: s.clips.filter((c) => e.shoot_ids.includes(c.shoot_id ?? '')).map((c) => ({ clip_id: c.id, filename: c.filename, path: c.path, duration_ms: c.duration_ms, size_bytes: c.size_bytes, url: null, media: 'video', shoot_id: c.shoot_id })) }, 'Files.') : refuse(404, 'not_found', 'That video no longer exists.');
      case 'studio_list_notes':
        return e ? readCard(threadId, tool, { kind: 'notes', ref: { kind: 'edit', id: e.id }, notes: s.notes.filter((n) => n.edit_id === e.id) }, 'Notes.') : refuse(404, 'not_found', 'That video no longer exists.');
      case 'studio_list_runs':
        return readCard(threadId, tool, { kind: 'runs', runs: s.runs.filter((r) => !r.outcome).map((r) => ({ kind: 'run', ref: { kind: 'run', id: r.id }, snapshot: r })) }, 'Runs.');
      case 'studio_compare_versions':
        return e ? readCard(threadId, tool, { kind: 'compare', ref: { kind: 'edit', id: e.id }, compare: { a: s.versions.find((v) => v.edit_id === e.id && v.number === args.a) ?? null, b: s.versions.find((v) => v.edit_id === e.id && v.number === args.b) ?? null, resolved_between: [] } }, 'Compare.') : refuse(404, 'not_found', 'That video no longer exists.');
      case 'studio_add_note': {
        if (!e) return refuse(404, 'not_found', 'That video no longer exists.');
        if (e.stage === 'posted') return refuse(409, 'posted_no_revisions', 'A posted video takes no more revisions.');
        const v = (args.version as number | undefined) ?? editView(e).latest_version ?? 1;
        const n = note({ id: id('n'), edit_id: e.id, version: v, at_ms: (args.at_ms as number | null | undefined) ?? null, body: String(args.body ?? ''), author_kind: via === 'proposal' || via === 'auto' ? 'agent' : 'user', created_at: now() });
        s.notes.push(n);
        event('note.created', n.id);
        return ok(`Note saved at ${n.at_ms != null ? clockOf(n.at_ms) : 'whole video'}.`, true, { kind: 'notes', ref: { kind: 'edit', id: e.id, version: v }, notes: [n] });
      }
      case 'studio_resolve_note':
      case 'studio_reopen_note': {
        const n = s.notes.find((x) => x.id === args.id);
        if (!n) return refuse(404, 'not_found', 'That note no longer exists.');
        n.status = tool === 'studio_resolve_note' ? 'resolved' : 'open';
        return ok(tool === 'studio_resolve_note' ? 'Note resolved.' : 'Note reopened.', true);
      }
      case 'studio_approve': {
        if (!e) return refuse(404, 'not_found', 'That video no longer exists.');
        const v = editView(e);
        if (s.notes.some((n) => n.edit_id === e.id && n.version === v.latest_version && ['open', 'sent', 'fixing'].includes(n.status))) {
          return refuse(409, 'notes_open', 'Approve is refused while notes are open. Request the revision or resolve them first');
        }
        if (e.stage !== 'review') return refuse(409, 'stage_move', `an edit can't move from ${e.stage} to approved`);
        Object.assign(e, { stage: 'approved', name_state: 'final', approved_version: v.latest_version, approved_at: now(), approved_by: ME });
        event('edit.stage', e.id);
        return ok(`${e.name} approved.`, false, editCard(e));
      }
      case 'studio_request_revision': {
        if (!e) return refuse(404, 'not_found', 'That video no longer exists.');
        const v = editView(e).latest_version;
        const open = s.notes.filter((n) => n.edit_id === e.id && n.version === v && n.status === 'open');
        if (!open.length && !args.ask && !(args.shots as unknown[] | undefined)?.length) return refuse(409, 'nothing_to_revise', 'There are no open notes or ask to send');
        const w = s.workers.find((x) => x.id === args.worker);
        if (w?.kind === 'cloud' && !args.confirm && !(argsConfirm.has(threadId ?? 'x'))) return refuse(412, 'confirm_required', `Wakes ${w.name}: about $1.20/h while it runs (est. $0.40)`);
        // The job pins each asked shot with its clip and times (Go's resolveShots) and knows its thread.
        const shots = ((args.shots as { shot_id: string; at_ms?: number | null }[] | undefined) ?? []).map((x) => {
          const h = s.shots.find((y) => y.shot_id === x.shot_id);
          return { shot_id: x.shot_id, clip_id: h?.clip_id ?? '', t_in_ms: h?.t_in_ms ?? 0, t_out_ms: h?.t_out_ms ?? 0, at_ms: x.at_ms ?? null };
        });
        const j = job({ id: id('job'), kind: 'revise', status: 'queued', edit_id: e.id, edit_name: e.name, position: 9, thread_id: threadId, worker_id: w?.id ?? null, ask: (args.ask as string) ?? null, payload: { graded: true, note_ids: open.map((n) => n.id), shoot_ids: e.shoot_ids, shots, skip_grade: false, test_footage: null } });
        s.jobs.push(j);
        open.forEach((n) => Object.assign(n, { status: 'sent', job_id: j.id }));
        e.stage = 'in_edit';
        event('job.queued', j.id);
        workerRevision(e, j);
        return ok(`Revision requested: ${open.length} ${open.length === 1 ? 'note' : 'notes'} sent.`);
      }
      case 'studio_mark_posted': {
        if (!e) return refuse(404, 'not_found', 'That video no longer exists.');
        s.posts.push({ id: id('post'), edit_id: e.id, platform: String(args.platform ?? 'instagram'), account: String(args.account ?? 'main'), post_type: String(args.post_type ?? 'main'), url: String(args.url ?? ''), posted_on: String(args.posted_on ?? DAY), views: null, views_at: null, cta: null, notes: null, source: 'hand', zernio_post_id: null, created_by: ME, created_at: now() });
        e.stage = 'posted';
        return ok(`${e.name} marked posted.`, true);
      }
      case 'studio_save_rule': {
        const scope = args.scope === 'global' ? 'universal' : String(args.scope ?? 'universal');
        s.rules.push(rule(id('rl'), scope, String(args.text ?? ''), 'active', { source: 'chat', hard: !!args.hard, edit_id: (args.edit as string) ?? null, style_id: (args.style as string) ?? null }));
        event('rule.saved', 'rule');
        return ok('Rule saved.');
      }
      case 'studio_cancel_request': {
        const j = s.jobs.find((x) => x.id === args.request);
        if (!j) return refuse(404, 'not_found', 'That request no longer exists.');
        if (j.status === 'queued') j.status = 'cancelled';
        else j.cancel_requested = true;
        return ok(`Cancel requested for ${j.edit_name}.`);
      }
      default:
        return ok(`${tool} ran.`);
    }
  };
  const argsConfirm = new Set<string>();
  /** A read command's card (via=command): Go posts it into the thread as a system message whose tool part is the read tool's. */
  const readCard = (threadId: string | null, tool: string, card: Json, summary: string) => {
    const t = threadId ? s.threads.find((x) => x.id === threadId) : null;
    let rid: string | null = null;
    if (t) rid = addMsg(t, { role: 'system', content: summary, parts: [{ type: 'tool', tool, status: 'ok', summary, card }] }).id;
    return { status: 201, body: { action: null, card, receipt_message_id: rid } };
  };
  const clockOf = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;

  // ---- thread machinery ----
  const threadView = (t: StudioThread) => {
    const last = t.messages[t.messages.length - 1];
    return {
      id: t.id, kind: 'direct', agent: AGENT, owner_user_id: ME, context_key: `studio:t:${t.id}`, title: t.title, memory_enabled: false, message_count: t.messages.length, last_message_at: last ? (last.created_at as string) : null,
      last_committed_seq: 0, archived_at: t.archived ? NOW : null, created_at: NOW, preview: last ? String(last.content).slice(0, 120) : '', last_role: last?.role ?? null,
    };
  };
  const emit = (t: StudioThread, event: string, data: unknown, at = 0, persisted = 0) => {
    if (persisted > t.seq) {
      t.seq = persisted;
      t.n = 0;
    }
    t.n++;
    t.events.push({ id: `${t.seq}.${t.n}`, event, data, due: Date.now() + at });
  };
  function addMsg(t: StudioThread, m: Partial<Msg> & { role: string; content: string }, at = 0, ev = 'message.created'): Msg {
    const seq = t.messages.length + 1;
    const msg: Msg = {
      id: id('smsg'), thread_id: t.id, seq, author_user_id: m.role === 'user' ? ME : null, agent_id: m.role === 'user' ? null : STUDIO_AGENT_ID, run_id: null, routed_agent_id: null, route_reason: null, route_note: null,
      screen_context: null, status: 'done', error_code: null, error_message: null, edited_at: null, created_at: now(), parts: [], ...m,
    } as Msg;
    t.messages.push(msg);
    emit(t, ev, msg, at, seq);
    return msg;
  }
  const approvals = new Map<string, { t: StudioThread; toolMsg: Msg; card: Json; tool: string; args: Json }>();
  const toolPart = (runId: string, tool: string, cls: string, args: Json, status: string, summary: string, card?: Json, approvalId?: string) => ({
    type: 'tool', run_id: runId, step: 1, tool, class: cls, args, args_summary: Object.entries(args).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', '), status, summary, links: [], ...(card ? { card } : {}), ...(approvalId ? { approval_id: approvalId } : {}),
  });
  /** Slow replies in flight (Esc stops them): the words, the pace, and the timer that finishes them. */
  const slowRuns = new Map<string, { t: StudioThread; replyId: string; words: string[]; gap: number; started: number; timer: ReturnType<typeof setTimeout> }>();
  const SHOOTS: Record<string, string> = { 'nov 19': 'sh-austin', austin: 'sh-austin', lisbon: 'sh-lisbon', office: 'sh-office' };
  const lastEditCard = (t: StudioThread) => {
    for (const m of [...t.messages].reverse()) {
      for (const p of m.parts as Json[]) {
        const c = p.card as Json | undefined;
        if (c?.kind === 'edit' && (c.ref as S['StudioRef'] | undefined)?.id) return s.edits.find((e) => e.id === (c.ref as S['StudioRef']).id);
      }
    }
    return undefined;
  };
  /**
   * studio_search_footage on the fake index, like Go's toolSearchFootage: the
   * level comes from the named source, else "index" when any source is
   * indexed; facets or text on a level-1 source with no shoot answer
   * not_configured (footage_index); a shoot on level 1 lists its clips by file.
   */
  const footageTurn = (content: string) => {
    const c = content.toLowerCase();
    const args: Json = {};
    const tod = ['night', 'morning', 'golden hour', 'sunset'].find((x) => c.includes(x));
    const type = ['wide', 'close-up', 'medium', 'drone'].find((x) => c.includes(x));
    if (tod) args.time_of_day = tod;
    if (type) args.shot_type = type;
    if (/\bwalk/.test(c)) args.activity = 'walking';
    const trip = Object.keys(SHOOTS).find((k) => c.includes(k));
    if (trip) args.trip = s.shoots.find((x) => x.id === SHOOTS[trip])?.title;
    const source = s.sources.find((x) => c.includes(x.name.toLowerCase()));
    if (source) args.source = source.name;
    const levelOf = (x: S['StudioSource']) => (s.settings.index_footage ? x.level : 'files');
    const level = source ? levelOf(source) : s.sources.some((x) => levelOf(x) === 'index') ? 'index' : 'files';
    const facets = !!(tod || type || args.activity);
    if (level !== 'index' && facets && !trip) {
      const msg = 'Footage index is not set up for this source.';
      return { tool: 'studio_search_footage', args, card: { kind: 'not_configured', capability: 'footage_index', message: msg, setup: '/studio/footage?tab=ingest' }, summary: 'That needs the footage index, and this footage is listed by shoot, date and file name only.', reply: 'That needs the footage index. This footage is listed by shoot, date and file name only.' };
    }
    if (level !== 'index') {
      const shootId = trip ? SHOOTS[trip] : undefined;
      const clips = s.clips.filter((x) => (!shootId || x.shoot_id === shootId) && (!source || x.source_id === source.id)).map((x) => ({ clip_id: x.id, filename: x.filename, path: x.path, duration_ms: x.duration_ms, size_bytes: x.size_bytes, url: null, media: x.media, shoot_id: x.shoot_id }));
      return { tool: 'studio_search_footage', args, card: { kind: 'files', level: 'files', versions: [], clips }, summary: `${clips.length} clips (listed by shoot and date; this source isn't indexed).`, reply: `${clips.length} clips from ${String(args.trip ?? 'that footage')}.` };
    }
    const items = s.shots.filter((h) => (!tod || h.time_of_day === tod) && (!type || (h.tags.shot_type ?? []).includes(type)) && (!args.activity || (h.tags.activity ?? []).includes('walking')) && (!trip || h.shoot_id === SHOOTS[trip]));
    return { tool: 'studio_search_footage', args, card: { kind: 'shots', items, mode: o.oeDown ? 'keyword' : 'hybrid', suggested: [] }, summary: `${items.length} shots.`, reply: `Found ${items.length} shots.` };
  };
  /** One scripted Studio turn: the ask picks the tool, like the Go stub. `selected` is the message's screen context (attached chips). */
  const turn = (t: StudioThread, content: string, selected: string[]) => {
    const runId = id('run');
    const replyId = id('smsg-reply');
    emit(t, 'run.started', { run_id: runId, agent_id: STUDIO_AGENT_ID, message_id: replyId, model: 'claude-sonnet-5-5', routed_to: null });
    const finish = (text: string) => {
      text.split(' ').forEach((w, i) => emit(t, 'token', { run_id: runId, message_id: replyId, text: (i ? ' ' : '') + w }));
      addMsg(t, { id: replyId, role: 'assistant', content: text, run_id: runId }, 300, 'message.done');
      emit(t, 'run.done', { run_id: runId, status: 'done', steps: 1, usage: { tokens_in: 10, tokens_out: 5, cost_cents: 0 } }, 300);
    };
    /** A long answer streamed a word every 250 ms, so Esc can stop it. */
    const slow = (text: string) => {
      const words = text.split(' ');
      const gap = 250;
      words.forEach((w, i) => emit(t, 'token', { run_id: runId, message_id: replyId, text: (i ? ' ' : '') + w }, gap * i));
      const timer = setTimeout(() => {
        slowRuns.delete(runId);
        addMsg(t, { id: replyId, role: 'assistant', content: text, run_id: runId }, 0, 'message.done');
        emit(t, 'run.done', { run_id: runId, status: 'done', steps: 0, usage: { tokens_in: 10, tokens_out: words.length, cost_cents: 0 } });
      }, gap * words.length + 300);
      slowRuns.set(runId, { t, replyId, words, gap, started: Date.now(), timer });
    };
    const read = (tool: string, args: Json, card: Json, summary: string, reply: string) => {
      emit(t, 'tool.call', { run_id: runId, step: 1, tool, class: 'read', args_summary: '' });
      emit(t, 'tool.result', { run_id: runId, step: 1, tool, status: 'ok', summary, links: [] });
      addMsg(t, { role: 'tool', content: summary, run_id: runId, parts: [toolPart(runId, tool, 'read', args, 'ok', summary, card)] });
      finish(reply);
    };
    /** A T1 tool the model calls runs inline (via auto): its tool row, then the server's receipt with Undo. */
    const auto = (tool: string, args: Json, reply: string) => {
      emit(t, 'tool.call', { run_id: runId, step: 1, tool, class: 'write', args_summary: '' });
      const out = doTool(tool, args, 'auto', t.id);
      const summary = out.status === 201 ? String(((out.body as { action: S['StudioAction'] }).action.result as Json)?.summary ?? `${tool} ran.`) : String((out.body as { error: { message: string } }).error.message);
      emit(t, 'tool.result', { run_id: runId, step: 1, tool, status: out.status === 201 ? 'ok' : 'error', summary, links: [] });
      finish(reply);
    };
    /**
     * A T2 call becomes M05's approval, shaped like Go's (gate.go plus Studio's
     * proposal hook): kind `studio.<tool>`, a direct thread's card summary is
     * generic and the real one is `summary_detail`, and the payload carries
     * effects, targets, the pinned shots and style (proposalDetail) and the
     * cost only when known.
     */
    const propose = (tool: string, cls: string, args: Json, summary: string, effects: string[], cost: { cents: number; statement: string } | null, targets: S['StudioRef'][] = []) => {
      const apId = id('approval-studio');
      const shots = ((args.shots as { shot_id: string; at_ms?: number | null }[] | undefined) ?? []).map((x) => {
        const h = s.shots.find((y) => y.shot_id === x.shot_id);
        return { shot_id: x.shot_id, at_ms: x.at_ms ?? null, ...(h ? { clip_id: h.clip_id, filename: h.filename, t_in_ms: h.t_in_ms, t_out_ms: h.t_out_ms } : {}) };
      });
      const st = typeof args.style === 'string' ? s.styles.find((x) => x.id === args.style) : undefined;
      const payload = { tool, class: cls, args, agent_id: STUDIO_AGENT_ID, agent_name: 'Studio', run_id: runId, thread_id: t.id, studio: true, effects, targets, cost, summary_detail: summary, ...(shots.length ? { shots } : {}), ...(st ? { style: { id: st.id, name: st.name } } : {}) };
      const card = { id: apId, kind: `studio.${tool.replace(/^studio_/, '')}`, class: cls, summary: 'Studio asks for approval in a private chat', payload, estimate_cents: cost?.cents ?? null, statement: cost?.statement ?? null, expires_at: '2026-11-23T12:00:00Z', status: 'pending', reason: null, reason_required: true };
      emit(t, 'tool.call', { run_id: runId, step: 1, tool, class: cls, args_summary: '' });
      emit(t, 'approval.required', { run_id: runId, step: 1, approval: card });
      const toolMsg = addMsg(t, { role: 'tool', content: 'Waiting for approval', run_id: runId, parts: [toolPart(runId, tool, cls, args, 'pending_approval', 'Waiting for approval', undefined, apId), { type: 'approval', approval: card }] });
      approvals.set(apId, { t, toolMsg, card, tool, args });
      finish(`${summary}. Confirm to run.`);
    };
    // The attached shots (screen-context chips `shot:<id>`), as Go reads them into the turn's refs.
    const attached = selected.filter((x) => x.startsWith('shot:')).map((x) => x.slice(5));
    /** Go's shotLine: "C0007.MP4 0:03 to 0:09 at 0:14" (the placement only when the ask gives one). */
    const shotLine = (shotId: string, at: number | null) => {
      const h = s.shots.find((x) => x.shot_id === shotId);
      const where = at != null ? ` at ${clockOf(at)}` : '';
      return h ? `${h.filename} ${clockOf(h.t_in_ms)} to ${clockOf(h.t_out_ms)}${where}` : `shot ${shotId}${where}`;
    };
    // The words, with each fos-ref link read as its label (Go's turn sees the refs separately).
    const c = content.replace(/\[([^\]\n]*)\]\(fos-ref:[^)\s]*\)/g, '$1').toLowerCase();
    const subject = t.subject ? s.edits.find((e) => e.id === t.subject!.id) : undefined;
    const at = /(\d+):(\d{2})/.exec(c);
    const atMs = at ? (Number(at[1]) * 60 + Number(at[2])) * 1000 : null;
    if (c.includes('walk me through')) {
      return slow('Here is how the Austin reel came together, step by step, from the first rough cut through every revision, the notes you left, what the editor changed each time, and what is still open on the latest version before you can approve it.');
    }
    if (c.includes('start an edit')) {
      const mac = [...s.workers].reverse().find((w) => w.kind === 'mac' && w.state !== 'offline') ?? s.workers[0];
      const shots = attached.map((x) => ({ shot_id: x }));
      return propose('studio_start_edit', 'spend', { shoots: ['sh-austin'], style: 'st-talk', format: 'short-form', worker: mac?.id ?? null, ...(shots.length ? { shots } : {}) }, 'Start an edit from Austin Nov 19', [`Creates the edit and its start_edit job on ${mac?.name ?? 'the first free machine'}`, ...attached.map((x) => `Uses ${shotLine(x, null)}`), `Runs on ${mac?.name ?? 'the first free machine'}. No compute cost.`], null, [{ kind: 'shoot', id: 'sh-austin' }]);
    }
    if (c.includes('swap') && attached.length) {
      const e = subject ?? s.edits[0]!;
      const v = editView(e).latest_version;
      const shots = attached.map((x) => ({ shot_id: x, at_ms: atMs }));
      return propose('studio_request_revision', 'spend', { edit: e.id, version: v, ask: content, shots }, `Request a revision of ${e.name} v${v}`, ['Starts a render on the mini', 'The edit goes back to In progress', ...shots.map((x) => `Brings in ${shotLine(x.shot_id, x.at_ms)}`)], null, [{ kind: 'edit', id: e.id, version: v }]);
    }
    if (c.includes('approve both')) {
      // A batch: one proposal, every target listed (§7.3).
      const es = s.edits.filter((e) => editView(e).display_stage === 'review' && e.name.startsWith('Austin'));
      return propose('studio_approve', 'write', { targets: es.map((e) => e.id) }, `Approve ${es.length} videos`, es.map((e) => `${e.name} moves to Finished`), null, es.map((e) => ({ kind: 'edit', id: e.id, version: editView(e).latest_version })));
    }
    if (c.includes('hook drags') || c.includes('fix that note') || c.includes('revis')) {
      const e = subject ?? s.edits[0]!;
      const v = editView(e).latest_version;
      const asked = c.includes('fix that note') ? {} : { ask: content };
      const night = c.includes('night vlog') ? s.styles.find((x) => x.name === 'Night vlog') : undefined;
      const cloud = c.includes('cloud') ? s.workers.find((w) => w.kind === 'cloud') : undefined;
      const effects = [`Starts a render on ${cloud?.name ?? 'the mini'}`, 'The edit goes back to In progress', ...(night ? ['Changes the style (an admin or owner must confirm)'] : [])];
      const cost = cloud ? { cents: 40, statement: `Wakes ${cloud.name}: about $1.20/h while it runs (est. $0.40)` } : null;
      return propose('studio_request_revision', 'spend', { edit: e.id, version: v, ...asked, ...(night ? { style: night.id } : {}), ...(cloud ? { worker: cloud.id } : {}) }, `Request a revision of ${e.name} v${v}`, effects, cost, [{ kind: 'edit', id: e.id, version: v }]);
    }
    if (c.includes('where')) {
      // Plain prose with a time in it: a timestamp chip when the subject has a player.
      return finish('The hook drags at 0:21, right after the first line.');
    }
    if (c.startsWith('note') || c.includes('add a note')) {
      const e = subject ?? s.edits[0]!;
      const body = (at ? content.slice(c.indexOf(at[0]) + at[0].length) : content.replace(/^(add a )?note\s*/i, '')).replace(/^[:,]?\s*/, '');
      return auto('studio_add_note', { edit: e.id, version: editView(e).latest_version, at_ms: atMs, body }, `Saved a note at ${atMs != null ? clockOf(atMs) : 'the whole video'}.`);
    }
    if (c.includes('notes')) {
      const e = subject ?? s.edits[0]!;
      const v = editView(e).latest_version;
      const notes = s.notes.filter((n) => n.edit_id === e.id && n.version === v && n.status === 'open');
      return read('studio_list_notes', { edit: e.id, version: v, status: 'open' }, { kind: 'notes', ref: { kind: 'edit', id: e.id, version: v }, notes }, `${notes.length} open notes.`, `${notes.length} notes are still open on v${v}.`);
    }
    if (c.includes('shot') || c.includes('footage') || c.includes('clips')) {
      const f = footageTurn(content);
      return read(f.tool, f.args, f.card, f.summary, f.reply);
    }
    if (c.includes('in review') || c.includes('review')) {
      const shootId = Object.entries(SHOOTS).find(([k]) => c.includes(k))?.[1];
      const items = s.edits.filter((e) => editView(e).display_stage === 'review' && (!shootId || e.shoot_ids.includes(shootId))).map(hit);
      return read('studio_search_edits', { stage: ['review'], ...(shootId ? { shoot: shootId } : {}) }, { kind: 'edit_list', filter: { stage: ['review'] }, items, more: false }, `${items.length} videos.`, `${items.length} videos are in Review.`);
    }
    if (c.includes('files')) {
      const out = doTool('studio_list_files', { edit: (subject ?? s.edits[0]!).id }, 'auto', null);
      const card = (out.body as { card: Json }).card;
      return read('studio_list_files', { edit: (subject ?? s.edits[0]!).id }, card, 'Files.', 'Here are its files.');
    }
    if (c.includes('play')) {
      const e = subject ?? lastEditCard(t) ?? s.edits[0]!;
      const m = /v(\d+)/.exec(c);
      const n = m ? Number(m[1]) : editView(e).latest_version;
      const card = { ...editCard(e), ref: { kind: 'edit', id: e.id, version: n }, play: true };
      return read('studio_get_edit', { edit: e.id, version: n, play: true }, card, `Playing ${e.name} v${n}`, `Playing ${e.name} v${n}.`);
    }
    if (c.includes('never') || c.includes('always')) {
      return read('studio_draft_rule', { text: content }, { kind: 'rule_draft', text: 'Never put captions over my face', why: 'You said never', scope: 'global', edit: subject?.id ?? null, hard: true, category: 'captions' }, 'Rule drafted.', 'Here is the rule. Save it to make it stick.');
    }
    if (c.includes('needs me') || c.includes('need')) {
      return read('studio_needs_you', {}, { kind: 'brief', brief: brief() }, 'The brief.', 'Here is what needs you.');
    }
    if (c.includes('ideas about')) {
      const items = s.ideas.filter((i) => !i.merged_into && i.title.toLowerCase().includes('night'));
      return read('studio_search_ideas', { q: 'night' }, { kind: 'idea_list', filter: { q: 'night' }, items, index: 'postgres', oe: null, more: false }, `${items.length} ideas.`, 'Here are your ideas.');
    }
    if (c.includes('save the idea')) {
      const it = idea(id('idea'), 'Gym then edit', { source: 'chat', created_at: now(), updated_at: now() });
      s.ideas.unshift(it);
      return read('studio_capture_idea', { title: it.title }, { kind: 'idea', idea: it, looks_like: [] }, 'Idea saved: Gym then edit.', 'Saved.');
    }
    if (c.includes('austin one')) {
      const picks = s.edits.filter((e) => e.name.startsWith('Austin')).map((e) => ({ ref: { kind: 'edit', id: e.id }, snapshot: editView(e) }));
      return read('studio_get_edit', { edit: 'the Austin one' }, { kind: 'pick', candidates: picks }, 'More than one video matches.', 'Which one?');
    }
    finish(`stub reply: ${content}`);
  };

  const link = (ideaId: string, kind: string, ref: string, role: string): S['StudioIdeaLink'] => ({ idea_id: ideaId, kind: kind as never, ref, role: role as never, created_by: ME, created_at: now(), resolved_ref: null, title: null });
  const resolveLink = (l: S['StudioIdeaLink']): S['StudioIdeaLink'] => {
    if (l.kind === 'idea') {
      const x = s.ideas.find((i) => i.id === l.ref);
      const kept = x?.merged_into ? s.ideas.find((i) => i.id === x.merged_into) : null;
      return { ...l, resolved_ref: kept?.id ?? null, title: (kept ?? x)?.title ?? null };
    }
    if (l.kind === 'edit') return { ...l, title: s.edits.find((e) => e.id === l.ref)?.name ?? null };
    return l;
  };
  const ideaSearch = (q: URLSearchParams): S['StudioIdeaSearch'] => {
    const term = (q.get('q') ?? '').toLowerCase().trim();
    const tags = (q.get('tags') ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const made = q.get('made');
    const unscheduled = q.get('unscheduled');
    const archived = q.get('archived') === 'true';
    const items = s.ideas.filter((x) => {
      if (x.merged_into || x.archived !== archived) return false;
      if (term && ![x.title, x.hook, x.body, x.notes, ...x.tags].join(' ').toLowerCase().includes(term)) return false;
      if (tags.some((t) => !x.tags.includes(t))) return false;
      const isMade = !!x.edit_id || s.ideaLinks.some((l) => l.idea_id === x.id && l.role === 'made');
      if (made != null && String(isMade) !== made) return false;
      const placed = !!x.day || s.entries.some((e) => e.idea_id === x.id);
      if (unscheduled != null && String(!placed) !== unscheduled) return false;
      return true;
    }).map((x) => ({ ...x, made: !!x.edit_id || s.ideaLinks.some((l) => l.idea_id === x.id && l.role === 'made') }));
    const oeOff = dep('optimal_engine') === 'not_set_up';
    const semantic = q.get('mode') === 'semantic' && !!term;
    const oe = oeOff ? { state: 'not_configured' as const, setup: '/connections#optimal_engine' } : o.oeDown && semantic ? { state: 'error' as const, error: 'OptimalEngine did not answer' } : semantic ? { state: 'live' as const } : null;
    return { items, next_cursor: null, index: semantic && oe?.state === 'live' ? 'postgres+optimal_engine' : 'postgres', oe };
  };

  const brief = (): S['StudioBrief'] => {
    const lines: S['StudioBriefLine'][] = [];
    const add = (key: string, items: { ref: S['StudioRef']; snapshot: unknown }[]) => items.length && lines.push({ key, count: items.length, items: items.slice(0, 6) });
    add('questions', s.runs.filter((r) => r.question && !r.answer && !r.outcome).map((r) => ({ ref: { kind: 'run', id: r.id }, snapshot: { ...r, name: r.question } })));
    add('review', s.edits.filter((e) => e.stage === 'review' && !e.set_aside).map((e) => ({ ref: { kind: 'edit', id: e.id }, snapshot: editView(e) })));
    add('failed', s.jobs.filter((j) => j.status === 'failed').map((j) => ({ ref: { kind: 'request', id: j.id }, snapshot: { name: j.edit_name, reason: j.reason } })));
    add('rendering', s.runs.filter((r) => !r.outcome).map((r) => ({ ref: { kind: 'run', id: r.id }, snapshot: { ...r, name: r.label } })));
    add('due', s.edits.filter((e) => e.due_on === DAY && e.stage !== 'approved' && e.stage !== 'posted').map((e) => ({ ref: { kind: 'edit', id: e.id }, snapshot: editView(e) })));
    add('unassigned', s.clips.filter((c) => !c.shoot_id && (c.dump_state === 'waiting' || c.dump_state === 'planned')).map((c) => ({ ref: { kind: 'clip', id: c.id }, snapshot: { name: c.filename } })));
    return { computed_at: NOW, lines };
  };

  const queueView = (): S['StudioQueueView'] => {
    const running = s.jobs.filter((j) => j.status === 'running').map((j) => ({ job: j, run: s.runs.find((r) => r.job_id === j.id) ?? null, worker: s.workers.find((w) => w.id === j.taken_by_worker_id) ?? null }));
    const next = s.jobs.filter((j) => j.status === 'queued' && !j.waiting_reason).sort((a, b) => a.position - b.position);
    const waiting = s.jobs.filter((j) => j.status === 'queued' && j.waiting_reason).map((j) => ({ job: j, reason: j.waiting_reason! }));
    const held = s.jobs.filter((j) => j.hold === 'grade');
    // The summary as Go computes it (W09-19): combined progress over everything in the queue.
    const inQueue = running.length + held.length + next.length + waiting.length;
    const frac = (r: S['StudioRun'] | null) => (r ? (r.pct != null ? Math.min(1, r.pct > 1 ? r.pct / 100 : r.pct) : r.phase_count > 0 ? Math.max(0, r.phase_index - 1) / r.phase_count : 0) : 0);
    const sum = running.reduce((n, x) => n + frac(x.run), 0);
    const etas = running.map((x) => x.run?.eta_s ?? null);
    const known = etas.length > 0 && etas.every((x) => x != null) && held.length === 0 && next.length + waiting.length === 0;
    const review = s.edits
      .filter((e) => e.stage === 'review' && !e.set_aside)
      .flatMap((e): S['StudioReviewRow'][] => {
        const v = s.versions.filter((x) => x.edit_id === e.id).sort((a, b) => b.number - a.number)[0];
        return v ? [{ edit_id: e.id, name: e.name, poster_url: v.poster_url ?? STUDIO_POSTER, version: v.number, created_at: v.created_at, unseen: v.seen_at == null }] : [];
      });
    return {
      paused: s.paused,
      session: s.session,
      running,
      next,
      waiting,
      held,
      failed_today: s.jobs.filter((j) => j.status === 'failed'),
      summary: {
        pct: inQueue ? Math.round((sum / inQueue) * 1000) / 10 : 0,
        in_queue: inQueue,
        running: running.length + held.length,
        waiting: next.length + waiting.length,
        eta_s: known ? Math.max(...(etas as number[])) : null,
      },
      review,
    };
  };
  if (o.offlineMac) {
    // The stale sweep (120 s past M06's 45 s) already put its job back in line.
    s.jobs.push(job({ id: 'j-requeued', kind: 'start_edit', status: 'queued', edit_id: 'e-austin-teaser', edit_name: 'Austin teaser (back in line)', position: 1, taken_by_worker_id: null }));
  }

  const calendar = (month: string): S['StudioCalendarView'] => {
    const [y, m] = month.split('-').map(Number);
    const days = new Date(y!, m!, 0).getDate();
    const out: S['StudioCalendarDay'][] = [];
    for (let d = 1; d <= days; d++) {
      const day = `${month}-${String(d).padStart(2, '0')}`;
      const wd = (new Date(y!, m! - 1, d).getDay() + 6) % 7;
      out.push({ day, entries: s.entries.filter((e) => e.day === day), pillar: s.pillars.find((p) => p.weekday === wd) ?? null });
    }
    const placedEdits = new Set(s.entries.map((e) => e.edit_id));
    const placedIdeas = new Set(s.entries.map((e) => e.idea_id));
    return {
      days: out,
      pillars: s.pillars,
      targets: s.targets,
      unplaced: [
        ...s.ideas.filter((i) => !placedIdeas.has(i.id)).map((i) => ({ id: i.id, kind: 'idea', title: i.title, stage: null })),
        ...s.edits.filter((e) => !placedEdits.has(e.id) && e.stage !== 'posted').map((e) => ({ id: e.id, kind: 'edit', title: e.name, stage: editView(e).display_stage })),
      ],
      zernio: { state: dep('zernio'), accounts: dep('zernio') === 'not_set_up' ? {} : { instagram: '@ada.builds', facebook: 'Ada Builds' } },
    };
  };

  const handle = async (r: Route) => {
    const req = r.request();
    const url = new URL(req.url());
    const m = req.method();
    if (m === 'OPTIONS') return r.fallback();
    let body: Json = {};
    try {
      body = (req.postDataJSON() as Json) ?? {};
    } catch {
      body = {};
    }
    const p = url.pathname;

    // ---- M05 thread routes for Studio threads ----
    if (p.startsWith('/api/v1/fos/threads')) {
      if (p === '/api/v1/fos/threads' && m === 'GET') {
        if (!s.threads.length) return r.fallback();
        const team = { id: 'thread-team', kind: 'team', agent: null, owner_user_id: null, context_key: null, title: 'Team', memory_enabled: true, message_count: 0, last_message_at: null, last_committed_seq: 0, archived_at: null, created_at: NOW, preview: '', last_role: null };
        return json(r, { items: [team, ...s.threads.map(threadView)], next_cursor: null });
      }
      const tm = p.match(/^\/api\/v1\/fos\/threads\/([^/]+)(\/.*)?$/);
      const t = tm ? s.threads.find((x) => x.id === tm[1]) : undefined;
      if (!t) return r.fallback();
      const rest = tm![2] ?? '';
      if (rest === '/messages' && m === 'GET') return json(r, { items: t.messages, next_cursor: null });
      if (rest === '/stream') return threadStream(r, t, req.headers()['last-event-id'] ?? url.searchParams.get('last_event_id'));
      if (rest === '/messages' && m === 'POST') {
        const content = String(body.content ?? '').trim();
        if (!content) return fail(r, 400, 'empty_message', 'Type a message first.');
        if (dep('llm') === 'not_set_up') return fail(r, 503, 'not_configured', 'Agent chat needs a model key.');
        if (!t.title) t.title = content.slice(0, 60);
        const msg = addMsg(t, { role: 'user', content, status: 'sent' });
        // Go's indexTurnRefs: a message naming exactly one edit pins it (a no-op when it already is the subject).
        const named = [...new Set([...content.matchAll(/fos-ref:edit\/([A-Za-z0-9_.-]+)/g)].map((x) => x[1]!))];
        if (named.length === 1 && t.subject?.id !== named[0]) {
          const e = s.edits.find((x) => x.id === named[0]);
          if (e) {
            t.subject = { kind: 'edit', id: e.id };
            addMsg(t, { role: 'system', content: `Subject: ${e.name}` });
          }
        }
        turn(t, content, ((body.screen_context as { selected_ids?: string[] } | undefined)?.selected_ids ?? []).map(String));
        return json(r, { message: msg, run_id: null, stream: `/api/v1/fos/threads/${t.id}/stream` }, 202);
      }
      if (rest === '' && m === 'PATCH') {
        if (typeof body.title === 'string') t.title = body.title;
        if (body.archived === true) t.archived = true;
        return json(r, threadView(t));
      }
      if (rest.startsWith('/runs/')) {
        // M05 run cancel: the reply stops where it is, saved as cancelled; confirmed actions stay done.
        const runId = rest.split('/')[2] ?? '';
        const live = slowRuns.get(runId);
        if (live) {
          clearTimeout(live.timer);
          slowRuns.delete(runId);
          const shown = Math.min(live.words.length, Math.floor((Date.now() - live.started) / live.gap) + 1);
          live.t.events = live.t.events.filter((e) => !(e.due > Date.now() && (e.data as Json | null)?.run_id === runId));
          addMsg(live.t, { id: live.replyId, role: 'assistant', content: live.words.slice(0, shown).join(' '), run_id: runId, status: 'cancelled' }, 0, 'message.done');
          emit(live.t, 'run.done', { run_id: runId, status: 'cancelled', steps: 0, usage: { tokens_in: 10, tokens_out: shown, cost_cents: 0 } });
        }
        return json(r, { id: runId, status: 'cancelled' });
      }
      return r.fallback();
    }
    if (p.startsWith('/api/v1/fos/approvals/')) {
      const [, , , , , apId, decision] = p.split('/');
      const ap = approvals.get(apId ?? '');
      const pr = s.postRuns.find((x) => x.approval_id === apId);
      if (pr) {
        if (decision === 'approve') Object.assign(pr, { status: 'running', step: 2, reads: 0 });
        else Object.assign(pr, { status: 'cancelled', fix_note: String(body.reason ?? '') });
        pr.steps[0] = { ...pr.steps[0]!, state: decision === 'approve' ? 'done' : 'failed' };
        return json(r, { id: apId, status: decision === 'approve' ? 'approved' : 'rejected' });
      }
      if (!ap) return r.fallback();
      if (ap.card.status !== 'pending') return fail(r, 409, 'approval_decided', `This approval is already ${String(ap.card.status)}.`);
      if (decision === 'reject') {
        ap.card.status = 'rejected';
        ap.card.reason = String(body.reason ?? '');
        Object.assign(ap.toolMsg.parts[0]!, { status: 'rejected', summary: `Rejected: ${ap.card.reason}` });
        emit(ap.t, 'message.created', ap.toolMsg);
        return json(r, { id: apId, status: 'rejected' });
      }
      ap.card.status = 'approved';
      let card: Json | undefined;
      let wrote = false;
      let summary = `${ap.tool} ran.`;
      if (ap.tool === 'studio_start_edit') {
        const e = edit({ id: id('e'), name: 'Austin Nov 19 edit', stage: 'in_edit', shoot_ids: ['sh-austin'], latest_version: null });
        s.edits.push(e);
        const w = s.workers.find((x) => x.id === ap.args.worker);
        const shots = ((ap.args.shots as { shot_id: string; at_ms?: number | null }[] | undefined) ?? []).map((x) => {
          const h = s.shots.find((y) => y.shot_id === x.shot_id);
          return { shot_id: x.shot_id, clip_id: h?.clip_id ?? '', t_in_ms: h?.t_in_ms ?? 0, t_out_ms: h?.t_out_ms ?? 0, at_ms: x.at_ms ?? null };
        });
        const j = job({ id: id('job'), kind: 'start_edit', status: 'queued', edit_id: e.id, edit_name: e.name, position: 0, thread_id: ap.t.id, worker_id: w?.id ?? null, payload: { graded: false, note_ids: [], shoot_ids: ['sh-austin'], shots, skip_grade: false, test_footage: null } });
        s.jobs.push(j);
        const rn = run({ id: id('run'), job_id: j.id, edit_id: e.id, worker_id: w?.id ?? null, label: e.name, phase: 'Queued', phase_index: 1, phase_count: 5 });
        s.runs.push(rn);
        card = { kind: 'run', ref: { kind: 'run', id: rn.id }, snapshot: rn, job: j };
        summary = `Queued: ${e.name} on ${w?.name ?? 'the first free machine'}.`;
        if (o.worker) workerStart(e, j);
      } else if (ap.tool === 'studio_approve') {
        const ids = (ap.args.targets as string[] | undefined) ?? [String(ap.args.edit)];
        const outs = ids.map((eid) => doTool('studio_approve', { edit: eid }, 'proposal', ap.t.id));
        wrote = outs.some((x) => x.status === 201);
        summary = `${outs.filter((x) => x.status === 201).length} of ${ids.length} approved.`;
      } else if (ap.tool === 'studio_request_revision') {
        // The confirmed tool runs once (via proposal) and writes its own action row and receipt.
        const out = doTool('studio_request_revision', { ...ap.args, confirm: true }, 'proposal', ap.t.id);
        wrote = out.status === 201;
        summary = wrote ? String(((out.body as { action: S['StudioAction'] }).action.result as Json)?.summary ?? 'Revision requested.') : String((out.body as { error: { message: string } }).error.message);
      }
      Object.assign(ap.toolMsg.parts[0]!, { status: 'ok', summary, ...(card ? { card } : {}) });
      ap.toolMsg.content = summary;
      emit(ap.t, 'approval.decided', { approval_id: apId, status: 'approved' });
      emit(ap.t, 'message.created', ap.toolMsg);
      if (!wrote) receipt(ap.t.id, actionRow(ap.tool, ap.args, 'proposal', ap.t.id, true, false, summary), summary);
      return json(r, { id: apId, status: 'approved' });
    }

    if (p === '/api/v1/fos/events' && o.liveEvents) {
      const after = Number(req.headers()['last-event-id'] ?? url.searchParams.get('last_event_id') ?? 0);
      const deadline = Date.now() + 1500;
      let ready = s.events.filter((e) => e.id > after);
      while (!ready.length && Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, 50));
        ready = s.events.filter((e) => e.id > after);
      }
      return r
        .fulfill({ status: 200, headers: { ...cors(r), 'content-type': 'text/event-stream' }, body: `retry: 150\n\n${ready.map((e) => `id: ${e.id}\nevent: studio\ndata: ${JSON.stringify(e)}\n\n`).join('')}: heartbeat\n\n` })
        .catch(() => undefined);
    }

    if (!p.startsWith(P)) return r.fallback();
    const sub = p.slice(P.length);
    const seg = sub.split('/').filter(Boolean);
    const q = url.searchParams;

    // ---- the test's hand on the fake worker (never called by the app) ----
    if (sub === '/__e2e/worker' && m === 'POST') {
      if (body.release) releaseWorker();
      return json(r, { held: holders.length, credits });
    }

    // ---- chat ----
    if (sub === '/status') {
      const cfg = Object.fromEntries((['llm', 'google_drive', 'miosa', 'glassjaw', 'zernio', 'apify', 'optimal_engine'] as const).map((k) => [k, dep(k)]));
      return json(r, {
        config: cfg,
        fakes: (api.state.fakes ?? []).length > 0,
        checklist: { footage: s.clips.length > 0, machine: s.workers.length > 0, pipeline: dep('glassjaw') !== 'not_set_up' },
        footage: { index_footage: s.settings.index_footage, photos: s.photos.length, by_source: s.sources.map((x) => ({ source_id: x.id, name: x.name, level: s.settings.index_footage ? x.level : 'files', clips: x.files, indexed: x.files, tagged: x.files })) },
      });
    }
    if (sub === '/brief') return json(r, brief());
    if (sub === '/imports' && m === 'GET') return json(r, list(s.imports.map(({ id, source, mode, counts, started_at, finished_at }) => ({ id, source, mode, counts, started_at, finished_at }))));
    if (seg[0] === 'imports' && seg[1]) {
      const run = s.imports.find((x) => x.id === seg[1]);
      return run ? json(r, run) : fail(r, 404, 'not_found', 'Not found.');
    }
    if (sub === '/threads' && m === 'GET') {
      const archived = q.get('archived') === 'true';
      const about = q.get('about')?.split(':')[1];
      const term = (q.get('q') ?? '').toLowerCase();
      const rows = s.threads.filter((t) => t.archived === archived && (!about || t.subject?.id === about) && (!term || t.title.toLowerCase().includes(term))).map((t) => ({ thread_id: t.id, title: t.title, subject: t.subject, preview: String(t.messages[t.messages.length - 1]?.content ?? '').slice(0, 120), last_message_at: NOW, archived_at: t.archived ? NOW : null, unread: t.unread }));
      return json(r, list(rows));
    }
    if (sub === '/threads' && m === 'POST') {
      const t: StudioThread = { id: `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`, title: '', subject: (body.about as S['StudioRef']) ?? null, messages: [], events: [], seq: 0, n: 0, unread: 0, archived: false };
      s.threads.unshift(t);
      return json(r, { thread_id: t.id, subject: t.subject }, 201);
    }
    if (seg[0] === 'threads' && seg[1]) {
      const t = s.threads.find((x) => x.id === seg[1]);
      if (!t) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'subject') {
        const ref = (body.subject as S['StudioRef'] | null) ?? null;
        // Go's SetSubject: the same subject again changes nothing and posts no note.
        if ((ref?.id ?? null) === (t.subject?.id ?? null) && (ref?.version ?? null) === (t.subject?.version ?? null)) return json(r, { subject: t.subject });
        t.subject = ref;
        const name = ref ? (s.edits.find((e) => e.id === ref.id)?.name ?? ref.id) : null;
        addMsg(t, { role: 'system', content: name ? `Subject: ${name}` : 'Subject cleared' });
        return json(r, { subject: ref });
      }
      if (seg[2] === 'player') {
        if (m === 'GET') return json(r, { player: t.player ?? null });
        t.player = body as S['StudioPlayerBody'];
        return r.fulfill({ status: 204, headers: cors(r) });
      }
      if (seg[2] === 'read') {
        t.unread = 0;
        return r.fulfill({ status: 204, headers: cors(r) });
      }
      return r.fulfill({ status: 204, headers: cors(r) });
    }
    if (sub === '/refs') {
      const refs = (q.get('refs') ?? '').split(',').filter(Boolean).map((k) => ({ kind: k.slice(0, k.indexOf(':')), id: k.slice(k.indexOf(':') + 1) }));
      return json(r, list(refs.map((ref) => ({ ref, ...snapshot(ref) }))));
    }
    if (sub === '/mentions') {
      const term = (q.get('q') ?? '').toLowerCase();
      const items = [
        ...s.edits.filter((e) => e.name.toLowerCase().includes(term)).sort((a, b) => Number(b.stage === 'review') - Number(a.stage === 'review')).map((e) => ({ ref: { kind: 'edit', id: e.id }, name: e.name, poster_url: null, stage: editView(e).display_stage })),
        ...s.shoots.filter((x) => x.title.toLowerCase().includes(term)).map((x) => ({ ref: { kind: 'shoot', id: x.id }, name: x.title, poster_url: null, stage: 'raw' })),
      ].slice(0, 20);
      return json(r, list(items));
    }
    if (sub === '/actions' && m === 'POST') {
      const out = doTool(String(body.tool), (body.args as Json) ?? {}, String(body.via), (body.thread_id as string) ?? null);
      if (body.confirm && out.status === 412) return json(r, doTool(String(body.tool), { ...((body.args as Json) ?? {}), confirm: true }, String(body.via), (body.thread_id as string) ?? null).body, 201);
      return json(r, out.body, out.status);
    }
    if (seg[0] === 'actions' && seg[2] === 'undo') {
      const a = s.actions.find((x) => x.id === seg[1]);
      if (!a) return fail(r, 404, 'not_found', 'Not found.');
      if (a.undone_at) return fail(r, 409, 'undo_used', 'That was already undone.');
      const args = (a.args ?? {}) as Json;
      if (a.tool === 'studio_add_note') {
        const n = [...s.notes].reverse().find((x) => x.body === args.body && x.edit_id === (args.edit as string));
        if (n && n.status !== 'open') return fail(r, 409, 'undo_blocked', 'The note was already sent to the revision');
        if (n) s.notes = s.notes.filter((x) => x !== n);
      }
      if (a.tool === 'studio_merge_ideas') {
        const mg = s.merges.get(a.id);
        const kept = s.ideas.find((x) => x.id === mg?.survivor);
        const gone = s.ideas.find((x) => x.id === mg?.merged);
        if (mg && kept && gone) {
          Object.assign(kept, { notes: mg.notes });
          Object.assign(gone, { merged_into: null });
          mg.moved.forEach((l) => (l.idea_id = gone.id));
        }
      }
      if (a.tool === 'studio_mark_posted') {
        const e = s.edits.find((x) => x.id === args.edit);
        if (e) {
          s.posts = s.posts.filter((x) => !(x.edit_id === e.id && x.url === args.url));
          e.stage = 'approved';
        }
      }
      a.undone_at = now();
      const u = actionRow(a.tool, args, a.via, a.thread_id, true, false, 'Undone');
      receipt(a.thread_id, u, `Undone: ${String((a.result as Json)?.summary ?? a.tool)}`);
      return json(r, { action: u, receipt_message_id: null }, 201);
    }

    // ---- edits and review ----
    if (sub === '/edits/search') {
      const stage = q.get('stage');
      const term = (q.get('q') ?? '').toLowerCase();
      return json(r, list(s.edits.filter((e) => (!stage || stage.split(',').includes(editView(e).display_stage)) && (!term || e.name.toLowerCase().includes(term))).map(hit)));
    }
    if (sub === '/edits/begin' && m === 'POST') {
      const shoots = (body.shoot_ids as string[]) ?? [];
      if (shoots.length < 1 || shoots.length > 12) return fail(r, 400, 'invalid_shoots', 'An edit takes 1 to 12 shoots.');
      const w = s.workers.find((x) => x.id === body.worker_id);
      if (w?.kind === 'cloud' && !body.confirm) return fail(r, 412, 'confirm_required', `Wakes ${w.name}: about $1.20/h while it runs (est. $0.40)`);
      const e = edit({ id: id('e'), name: `${s.shoots.find((x) => x.id === shoots[0])?.title ?? 'New'} edit`, stage: 'in_edit', shoot_ids: shoots });
      s.edits.push(e);
      const j = job({ id: id('job'), kind: 'start_edit', status: 'queued', edit_id: e.id, edit_name: e.name, position: 5, worker_id: w?.id ?? null, payload: { graded: !!body.graded, note_ids: [], shoot_ids: shoots, shots: ((body.shots as { shot_id: string }[]) ?? []).map((x) => ({ shot_id: x.shot_id, clip_id: 'c', t_in_ms: 0, t_out_ms: 1000, at_ms: null })), skip_grade: !!body.skip_grade, test_footage: null } });
      s.jobs.push(j);
      lastBegin = body;
      // The grade handoff (W05): a cloud edit of an ungraded shoot, not skipped, with a Mac that can grade.
      const mac = s.workers.find((x) => x.kind === 'mac' && x.can_grade && x.state !== 'offline');
      const ungraded = s.shoots.some((x) => shoots.includes(x.id) && x.graded === false);
      if (w?.kind === 'cloud' && mac && ungraded && !body.skip_grade) void workerGrade(e, j, w, mac);
      else if (o.worker) workerStart(e, j);
      return json(r, { edit_id: e.id, job_id: j.id, warnings: [] }, 201);
    }
    if (seg[0] === 'edits' && seg[1]) {
      const e = s.edits.find((x) => x.id === seg[1]);
      if (!e) return fail(r, 404, 'not_found', 'Not found.');
      const rest = seg.slice(2).join('/');
      if (!rest && m === 'GET') return json(r, detail(e));
      if (!rest && m === 'PATCH') {
        if (body.name && e.name_state === 'final') return fail(r, 409, 'name_locked', 'The name is final after the first approval');
        Object.assign(e, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)));
        return json(r, editView(e));
      }
      if (rest === 'files') return json(r, { versions: s.versions.filter((v) => v.edit_id === e.id), clips: [] });
      if (rest === 'compare') return json(r, { a: s.versions.find((v) => v.edit_id === e.id && v.number === Number(q.get('a'))) ?? null, b: s.versions.find((v) => v.edit_id === e.id && v.number === Number(q.get('b'))) ?? null, resolved_between: [] });
      if (rest === 'timeline') return json(r, { events: [{ at: NOW, kind: 'version', actor: 'worker', summary: `v${editView(e).latest_version ?? 0} landed`, data: null }] });
      if (rest === 'seen') {
        s.versions.filter((v) => v.edit_id === e.id && v.number === body.version).forEach((v) => (v.seen_at = NOW));
        return r.fulfill({ status: 204, headers: cors(r) });
      }
      if (rest === 'unapprove') {
        e.stage = 'review';
        return json(r, editView(e));
      }
      if (rest === 'approve') {
        const out = doTool('studio_approve', { edit: e.id }, 'watch', null);
        return out.status === 201 ? json(r, editView(e)) : json(r, out.body, out.status);
      }
      if (rest === 'rerender') return json(r, { job_id: id('job') }, 201);
      if (rest === 'handoff') {
        const row = s.team.rows.find((x) => x.edit_id === e.id);
        const next = { send_for_approval: 'with_reviewer', send_back: 'editing', take_over: 'editing', release: 'passed', keep: 'editing' }[String(body.action)] ?? 'editing';
        if (row) Object.assign(row, { state: next, since: now() });
        s.team.log.unshift({ id: s.team.log.length + 1, action: String(body.action), actor_user_id: ME, created_at: now(), edit_id: e.id, shoot_id: null, note: (body.note as string) ?? null, version: editView(e).latest_version });
        return json(r, editView(e));
      }
      if (rest === 'post-runs' && m === 'POST') {
        if (dep('zernio') === 'not_set_up') return fail(r, 503, 'not_configured', 'Zernio is not set up.');
        if (e.stage !== 'approved') return fail(r, 409, 'post_not_approved', 'approve the video first');
        if (s.postRuns.some((x) => x.edit_id === e.id && ['queued', 'review', 'running'].includes(x.status))) return fail(r, 409, 'post_open_run', 'this video is already being posted');
        const v = editView(e).latest_version ?? 1;
        const pr = {
          id: id('pr'), edit_id: e.id, version: v, status: 'review', step: 1, caption: String(body.caption), keyword: (body.keyword as string) ?? null, platforms: (body.platforms as string[]) ?? ['instagram'], when_mode: String(body.when_mode ?? 'now'), dry: !!body.dry,
          approval_id: id('approval-post'), idempotency_key: `fos-post:${e.id}:v${v}`, created_at: now(), created_by: ME, due_at: null, error: null, fb_url: null, finished_at: null, fix_note: null, ig_url: null, zernio_media_url: null, zernio_post_id: null,
          steps: ['review', 'upload', 'post', 'verify'].map((st) => ({ step: st, state: st === 'review' ? 'running' : 'waiting', note: null, link: null, started_at: null, finished_at: null })), reads: 0,
        };
        s.postRuns.push(pr);
        return json(r, { post_run: pr, approval_id: pr.approval_id }, 202);
      }
      if (rest === 'publish/preview') {
        if (s.publishes.hour >= 6) return json(r, { accounts: { instagram: { id: 'acc-ig', name: '@ada.builds' } }, used: s.publishes, limits: { hour: 6, day: 20 } });
        return json(r, { accounts: Object.fromEntries(((body.platforms as string[]) ?? ['instagram']).map((pl) => [pl, { id: `acc-${pl}`, name: pl === 'instagram' ? '@ada.builds' : 'Ada Builds' }])), used: s.publishes, limits: { hour: 6, day: 20 } });
      }
      if (rest === 'publish') {
        if (s.publishes.hour >= 6) return fail(r, 409, 'member_rate_hour', 'You can publish 6 times an hour. Try again later.');
        s.publishes.hour++;
        s.publishes.day++;
        return json(r, { publishes: [{ id: id('pub'), edit_id: e.id, platform: 'instagram', actor_user_id: ME, status: 'posted', url: 'https://instagram.com/p/new', zernio_post_id: 'z1', error: null, created_at: now(), finished_at: now() }] });
      }
      if (rest === 'notes' && m === 'POST') {
        const out = doTool('studio_add_note', { edit: e.id, ...body }, 'watch', null);
        return json(r, out.body, out.status);
      }
      if (rest === 'revisions' && m === 'POST') {
        const out = doTool('studio_request_revision', { edit: e.id, ...body }, 'watch', null);
        return json(r, out.status === 201 ? { job_id: 'job', notes_sent: 1 } : out.body, out.status);
      }
      return fail(r, 404, 'not_found', 'Not found.');
    }
    if (seg[0] === 'notes' && seg[1]) {
      const n = s.notes.find((x) => x.id === seg[1]);
      if (!n) return fail(r, 404, 'not_found', 'Not found.');
      if (m === 'DELETE') {
        if (n.status !== 'open') return fail(r, 409, 'note_not_open', 'Only an open note can be changed');
        s.notes = s.notes.filter((x) => x !== n);
        return r.fulfill({ status: 204, headers: cors(r) });
      }
      if (m === 'PATCH') {
        if (n.status !== 'open') return fail(r, 409, 'note_not_open', 'Only an open note can be changed');
        Object.assign(n, body);
        return json(r, n);
      }
      n.status = seg[2] === 'resolve' ? 'resolved' : 'open';
      return json(r, n);
    }
    if (seg[0] === 'posts' && seg[1]) {
      const pp = s.posts.find((x) => x.id === seg[1]);
      if (!pp) return fail(r, 404, 'not_found', 'Not found.');
      Object.assign(pp, body);
      return json(r, pp);
    }
    if (seg[0] === 'post-runs' && seg[1]) {
      const pr = s.postRuns.find((x) => x.id === seg[1]);
      if (!pr) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'retry') {
        Object.assign(pr, { status: 'running', error: null, reads: 0, retried: true });
        pr.steps = pr.steps.map((st) => (st.state === 'failed' ? { ...st, state: 'running' } : st));
        return json(r, pr);
      }
      if (seg[2] === 'cancel') {
        pr.status = 'cancelled';
        return json(r, pr);
      }
      if (pr.status === 'running') {
        pr.reads++;
        const order = ['review', 'upload', 'post', 'verify'];
        const fails = o.postError && !(pr as Json).retried;
        const at = Math.min(3, 1 + pr.reads);
        pr.steps = pr.steps.map((st, i) => (i < at ? { ...st, state: 'done' } : i === at ? { ...st, state: 'running' } : st));
        if (fails && at >= 2) {
          pr.steps[2] = { ...pr.steps[2]!, state: 'failed', note: 'Zernio: 502 from Instagram' };
          Object.assign(pr, { status: 'failed', step: 3, error: 'Zernio answered 502: Instagram did not take the post.' });
        } else if (pr.reads >= 3) {
          pr.steps = order.map((st, i) => ({ ...pr.steps[i]!, state: 'done' }));
          Object.assign(pr, { status: 'posted', step: 4, ig_url: 'https://instagram.com/p/launch', fb_url: pr.platforms.includes('facebook') ? 'https://facebook.com/launch' : null, finished_at: now() });
          const e = s.edits.find((x) => x.id === pr.edit_id);
          if (e && !s.posts.some((x) => x.zernio_post_id === pr.id)) {
            e.stage = 'posted';
            s.posts.push({ id: id('post'), edit_id: e.id, platform: 'instagram', account: 'main', post_type: 'main', url: pr.ig_url, posted_on: DAY, views: null, views_at: null, cta: null, notes: null, source: 'post_run', zernio_post_id: pr.id, created_by: ME, created_at: now() });
          }
        }
      }
      return json(r, pr);
    }

    // ---- footage ----
    if (sub === '/footage/status') {
      const tagged = s.shots.length;
      return json(r, {
        clips: s.clips.length, photos: s.photos.length, indexed_pct: s.clips.length ? 100 : null, shots: s.shots.length, tagged, transcribed: 0, bytes: s.clips.reduce((n, c) => n + c.size_bytes, 0), jobs_waiting: 0, index_footage: s.settings.index_footage,
        by_source: s.sources.map((x) => ({ source_id: x.id, name: x.name, level: s.settings.index_footage ? x.level : 'files', clips: x.files, indexed: x.level === 'index' ? x.files : 0, tagged: x.level === 'index' ? x.files : 0 })),
        errors: [],
      });
    }
    if (sub === '/footage/search') return json(r, { items: searchShots(q), mode: o.oeDown ? 'keyword' : 'hybrid', next_cursor: null, suggested: [] });
    if (seg[0] === 'footage' && seg[1] === 'shots' && seg[2]) {
      const h = s.shots.find((x) => x.shot_id === seg[2]);
      if (!h) return fail(r, 404, 'not_found', 'Not found.');
      const c = s.clips.find((x) => x.id === h.clip_id) ?? clip({ id: h.clip_id, filename: h.filename });
      return json(r, { shot: { id: h.shot_id, clip_id: h.clip_id, t_in_ms: h.t_in_ms, t_out_ms: h.t_out_ms, caption: h.caption, tags: h.tags, time_of_day: h.time_of_day, setting: h.setting, energy: 'calm', people_count: 1, activity: h.tags.activity ?? [], shot_type: h.tags.shot_type ?? [], quality: ['good'], orientation: 'portrait', suggested: [], tag_sources: {}, tagged_at: NOW, thumb_url: null, transcript: null }, clip: c, clip_url: STUDIO_CLIP, keyframe_urls: [], neighbours: [], tag_sources: { shot_type: { source: 'vision', confidence: 0.9 } }, transcript: null });
    }
    if (sub === '/photos/search') return json(r, { items: s.photos, mode: 'hybrid', next_cursor: null });
    if (sub === '/sources' && m === 'GET') return json(r, list(s.sources));
    if (sub === '/sources' && m === 'POST') {
      if (dep('google_drive') === 'not_set_up') return fail(r, 503, 'not_configured', 'Google Drive is not set up.');
      const src: S['StudioSource'] = { id: id('src'), kind: String(body.kind), name: String(body.name), drive_folder_id: String(body.drive_folder_id), files: 0, photos: 0, level: 'files', last_scan_at: null, state: 'active', error: null, created_at: now() };
      s.sources.push(src);
      return json(r, src, 201);
    }
    if (seg[0] === 'sources' && seg[1]) {
      if (seg[2] === 'scan') return json(r, { scan_id: id('scan'), added: 0, stable: 0 }, 202);
      if (m === 'DELETE') return json(r, { approval_id: id('approval-src') }, 202);
    }
    if (sub === '/uploads' && m === 'POST') {
      const up = id('up');
      s.uploads.set(up, { name: String(body.name), parts: 0, total: Math.max(1, Math.ceil(Number(body.size_bytes) / 52428800)), purpose: String(body.purpose) });
      return json(r, { id: up, chunk_bytes: 52428800, parts_total: s.uploads.get(up)!.total }, 201);
    }
    if (seg[0] === 'uploads' && seg[1]) {
      const up = s.uploads.get(seg[1]);
      if (!up) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'parts') {
        up.parts++;
        return json(r, { n: Number(seg[3]), etag: `etag-${seg[3]}` });
      }
      if (seg[2] === 'complete') {
        let c: S['StudioClip'] | null = null;
        if (up.purpose === 'footage') {
          let src = s.sources.find((x) => x.kind === 'upload');
          if (!src) {
            src = { id: 'src-upload', kind: 'upload', name: 'Uploads', drive_folder_id: null, files: 0, photos: 0, level: 'index', last_scan_at: null, state: 'active', error: null, created_at: now() };
            s.sources.push(src);
          }
          src.files++;
          c = clip({ id: id('clip'), filename: up.name, origin: 'upload', source_id: src.id, shoot_id: null, dump_state: 'waiting', index_state: 'pending' });
          s.clips.push(c);
          // The fake worker indexes it: one shot per upload.
          s.shots.push({ ...shot(s.shots.length, 'sh-upload', 'Uploads', 'night', 'outdoor', 'wide', `Uploaded ${up.name}`), clip_id: c.id });
        }
        return json(r, { upload: { id: seg[1], state: 'complete' }, clip: c, asset: null });
      }
    }
    if (sub === '/dump') {
      const files = s.clips.filter((c) => c.source_id === q.get('source_id') && (c.dump_state === 'waiting' || c.dump_state === 'planned'));
      return json(r, { files, waiting: files.length, stable: files.filter((f) => f.stable_at).length, plans: s.plans.filter((x) => x.source_id === q.get('source_id')) });
    }
    if (sub === '/dump/plans' && m === 'POST') {
      const files = s.clips.filter((c) => c.source_id === body.source_id && c.dump_state === 'waiting' && c.stable_at);
      if (!files.length) return fail(r, 409, 'dump_nothing_stable', 'Nothing has finished uploading yet');
      const plan: S['StudioDumpPlan'] = {
        id: id('plan'), source_id: String(body.source_id), status: 'proposed', applied_at: null, undo_until: null, created_at: now(), created_by: ME, error: null, reason: null,
        body: { groups: [{ key: 'g1', family: 'phone', camera: 'iPhone', days: [DAY], time: 'guessed', label: `iPhone ${DAY}`, summary: 'Two phone clips', graded: null, size_bytes: 240_000_000, duration_s: 40, clip_ids: files.map((f) => f.id), target_title: `iPhone ${DAY}`, ignored: false }], duplicates: {}, left_in_dump: [] },
      };
      s.plans.push(plan);
      return json(r, plan, 201);
    }
    if (seg[0] === 'dump' && seg[1] === 'plans' && seg[2]) {
      const plan = s.plans.find((x) => x.id === seg[2]);
      if (!plan) return fail(r, 404, 'not_found', 'Not found.');
      if (m === 'PATCH') {
        const g = plan.body.groups.find((x) => x.key === body.key);
        if (g && body.op === 'retarget') g.target_title = String(body.title);
        if (g && body.op === 'ignore') g.ignored = !!body.ignored;
        return json(r, plan);
      }
      if (seg[3] === 'apply') {
        for (const g of plan.body.groups.filter((x) => !x.ignored)) {
          const sh: S['StudioShoot'] = { id: id('sh'), title: g.target_title, shot_on: DAY, graded: null, assignee_user_id: null, brief: null, camera: g.camera, clip_count: g.clip_ids.length, created_at: now(), dump_plan_id: plan.id, edit_count: 0, ignored: false, pillar: null, poster_url: null, source_id: plan.source_id, updated_at: now() };
          s.shoots.push(sh);
          s.clips.filter((c) => g.clip_ids.includes(c.id)).forEach((c) => Object.assign(c, { shoot_id: sh.id, dump_state: 'organized' }));
        }
        Object.assign(plan, { status: 'applied', applied_at: now(), undo_until: new Date(Date.now() + 86400_000).toISOString() });
        return json(r, plan);
      }
      if (seg[3] === 'undo') {
        const made = s.shoots.filter((x) => x.dump_plan_id === plan.id);
        s.clips.filter((c) => made.some((x) => x.id === c.shoot_id)).forEach((c) => Object.assign(c, { shoot_id: null, dump_state: 'waiting' }));
        s.shoots = s.shoots.filter((x) => x.dump_plan_id !== plan.id);
        Object.assign(plan, { status: 'undone', undo_until: null });
        return json(r, plan);
      }
    }
    if (sub === '/shoots') return json(r, list(s.shoots.map((x) => ({ ...x, clip_count: s.clips.filter((c) => c.shoot_id === x.id).length }))));
    if (seg[0] === 'shoots' && seg[1]) {
      const sh = s.shoots.find((x) => x.id === seg[1]);
      if (!sh) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'clips') {
        const moved = s.clips.filter((c) => ((body.clip_ids as string[]) ?? []).includes(c.id));
        moved.forEach((c) => Object.assign(c, { shoot_id: sh.id, dump_state: 'organized' }));
        return json(r, { shoot: sh, moved: moved.length });
      }
      if (seg[2] === 'pass') {
        sh.assignee_user_id = (body.user_id as string) ?? null;
        return json(r, sh);
      }
      if (m === 'PATCH') Object.assign(sh, body);
      return json(r, { ...sh, clips: s.clips.filter((c) => c.shoot_id === sh.id) });
    }

    // ---- queue, jobs, workers ----
    if (sub === '/queue' && m === 'GET') return json(r, queueView());
    if (sub === '/queue' && m === 'PATCH') {
      ((body.order as string[]) ?? []).forEach((jid, i) => {
        const j = s.jobs.find((x) => x.id === jid);
        if (j) j.position = i + 10;
      });
      return json(r, { next: queueView().next });
    }
    if (sub === '/queue/pause') {
      s.paused = !!body.paused;
      return json(r, { paused: s.paused });
    }
    if (sub === '/queue/stream') return r.fulfill({ status: 200, headers: { ...cors(r), 'content-type': 'text/event-stream' }, body: 'retry: 3600000\n\n: heartbeat\n\n' });
    if (seg[0] === 'jobs' && seg[1]) {
      const j = s.jobs.find((x) => x.id === seg[1]);
      if (seg[2] === 'stream') return jobStream(r, seg[1]!, req.headers()['last-event-id'] ?? q.get('last_event_id'));
      if (!j) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'cancel') {
        if (j.status === 'queued') j.status = 'cancelled';
        else {
          // The fake worker stops at its next safe point and finishes cancelled.
          Object.assign(j, { status: 'cancelled', cancel_requested: true, finished_at: now() });
          const w = s.workers.find((x) => x.id === j.taken_by_worker_id);
          if (w) Object.assign(w, { state: 'idle', current_job_id: null });
          s.runs.filter((x) => x.job_id === j.id).forEach((x) => (x.outcome = 'cancelled'));
        }
        return json(r, j);
      }
      if (m === 'PATCH') {
        if (j.status !== 'queued') return fail(r, 409, 'job_not_queued', 'only a waiting job moves');
        j.worker_id = (body.worker_id as string) ?? null;
        j.waiting_reason = null;
        return json(r, j);
      }
      return json(r, j);
    }
    if (seg[0] === 'runs' && seg[1] && seg[2] === 'answer') {
      const rn = s.runs.find((x) => x.id === seg[1]);
      if (!rn) return fail(r, 404, 'not_found', 'Not found.');
      if (!rn.question) return fail(r, 409, 'no_question', 'The run has no question.');
      Object.assign(rn, { answer: body.answer, answered_by: ME, answered_at: now() });
      // The worker reads the answer on its next poll and goes on.
      if (rn.job_id) pushJob(rn.job_id, 'answer', { answer: body.answer, by: ME });
      event('run.answered', rn.id, `The run's question was ${String(body.answer)}.`);
      answered.get(rn.id)?.();
      answered.delete(rn.id);
      return json(r, rn);
    }
    if (seg[0] === 'runs' && seg[1]) {
      const rn = s.runs.find((x) => x.id === seg[1]);
      return rn ? json(r, rn) : fail(r, 404, 'not_found', 'Not found.');
    }
    if (sub === '/workers' && m === 'GET') {
      const cloud = s.workers.filter((w) => w.kind === 'cloud');
      return json(r, { items: s.workers, spend: { cents_per_hour: cloud.length ? 120 : null, cents_per_day_estimate: cloud.length ? 480 : null, on: s.workers.filter((w) => w.state !== 'offline' && w.state !== 'asleep').length, credits_left: null, rate_not_given_workers: [], setup_href: null, unknown_rate_count: 0 } });
    }
    if (sub === '/workers' && m === 'POST') {
      if (s.workers.some((w) => w.computer_id === body.computer_id)) return fail(r, 409, 'profile_exists', 'This machine already has a Studio profile.');
      const w = worker(id('w'), 'New Mac', 'mac', 'starting', { computer_id: String(body.computer_id), can_grade: !!body.can_grade, caps: body.can_grade ? ['edit', 'render', 'grade'] : ['edit', 'render'] });
      s.workers.push(w);
      return json(r, w, 201);
    }
    if (sub === '/workers/cloud') {
      if (!body.confirm) return fail(r, 412, 'confirm_required', `${body.count} × small ≈ $${(Number(body.count) * 0.6).toFixed(2)}/h while running`);
      const made = Array.from({ length: Number(body.count) }, () => worker(id('w'), `Cloud worker ${++ids}`, 'cloud', 'starting', { setup_step: 1, cents_per_hour: 60 }));
      s.workers.push(...made);
      return json(r, { made }, 201);
    }
    if (seg[0] === 'workers' && seg[1]) {
      const w = s.workers.find((x) => x.id === seg[1]);
      if (!w) return fail(r, 404, 'not_found', 'Not found.');
      if (m === 'DELETE') return json(r, { approval_id: id('approval-worker') }, 202);
      if (seg[2] === 'pause') w.paused = true;
      if (seg[2] === 'resume') w.paused = false;
      if (m === 'PATCH') Object.assign(w, body);
      return json(r, seg[2] === 'resize' ? { worker: w, cents_per_hour: 120, restarted: false } : w);
    }
    if (sub === '/worker-presets') return json(r, list([]));

    // ---- library ----
    if (sub === '/styles' && m === 'GET') return json(r, list(s.styles.filter((x) => !q.get('status') || x.status === q.get('status'))));
    if (sub === '/styles' && m === 'POST') {
      const st = style(id('st'), String(body.name), 'ready', { format: String(body.format ?? 'short-form') });
      s.styles.push(st);
      return json(r, st, 201);
    }
    if (sub === '/styles/train') {
      const st = style(id('st'), String(body.name ?? 'New style'), 'training', { purpose: String(body.purpose) });
      s.styles.push(st);
      // The fake worker (ok): the demo lands and the style moves to review.
      setTimeout(() => {
        Object.assign(st, { status: 'review', demo_edit_id: 'e-austin-teaser', versions: [{ number: 1, created_at: now(), demo_edit_id: 'e-austin-teaser', gate_report: { pacing: 'pass' }, reject_lines: [], rejected: false }] });
        event('style.status', st.id, `${st.name} is ready for review`);
      }, 500);
      return json(r, { style_id: st.id, job_id: id('job') }, 201);
    }
    if (seg[0] === 'styles' && seg[1]) {
      const st = s.styles.find((x) => x.id === seg[1]);
      if (!st) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'versions' && seg[4] === 'reject') {
        const v = st.versions?.find((x) => x.number === Number(seg[3]));
        if (v) Object.assign(v, { rejected: true, reject_lines: body.lines });
        for (const line of (body.lines as string[]) ?? []) s.rules.push(rule(id('rl'), 'style', line, 'active', { style_id: st.id, source: 'reject' }));
      }
      if (seg[2] === 'approve') st.status = 'ready';
      if (seg[2] === 'archive') st.status = 'archived';
      if (seg[2] === 'restore') st.status = 'ready';
      return json(r, st);
    }
    if (sub === '/skills') return json(r, list(s.skills.map(({ body: _b, ...k }) => (void _b, k))));
    if (seg[0] === 'skills' && seg[1]) {
      const k = s.skills.find((x) => x.slug === seg[1]);
      return k ? json(r, k) : fail(r, 404, 'not_found', 'Not found.');
    }
    if (sub === '/rules' && m === 'GET') return json(r, list(s.rules.filter((x) => !q.get('status') || x.status === q.get('status'))));
    if (sub === '/rules' && m === 'POST') {
      const rl = rule(id('rl'), String(body.scope), String(body.body), 'active', { category: String(body.category), hard: !!body.hard });
      s.rules.push(rl);
      return json(r, rl, 201);
    }
    if (seg[0] === 'rules' && seg[1]) {
      const rl = s.rules.find((x) => x.id === seg[1]);
      if (!rl) return fail(r, 404, 'not_found', 'Not found.');
      rl.status = { promote: 'active', dismiss: 'dismissed', retire: 'retired' }[seg[2] ?? ''] ?? rl.status;
      return json(r, rl);
    }
    if (sub === '/assets' && m === 'GET') return json(r, list(s.assets.filter((x) => !q.get('kind') || x.kind === q.get('kind'))));
    if (sub === '/assets' && m === 'POST') {
      const a = asset({ id: id('asset'), kind: String(body.kind ?? 'other'), name: String(body.name ?? 'Upload'), tags: (body.tags as string[]) ?? [], source: 'drop' });
      s.assets.push(a);
      return json(r, a, 201);
    }
    if (seg[0] === 'assets' && seg[1]) {
      const as = s.assets.find((x) => x.id === seg[1]);
      if (!as) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'ban') Object.assign(as, { banned: true, banned_at: now() });
      if (seg[2] === 'unban') Object.assign(as, { banned: false, banned_at: null });
      return json(r, as);
    }

    // ---- calendar, ideas, tracker ----
    if (sub === '/calendar') return json(r, calendar(q.get('month') ?? '2026-11'));
    if (sub === '/entries' && m === 'POST') {
      const day = String(body.day);
      if (s.entries.filter((x) => x.day === day).length >= 2) return fail(r, 409, 'slot_full', 'That day already has 2 posts');
      if (body.edit_id && s.entries.some((x) => x.edit_id === body.edit_id)) return fail(r, 409, 'already_placed', 'Already on the calendar');
      const title = body.edit_id ? (s.edits.find((x) => x.id === body.edit_id)?.name ?? '') : (s.ideas.find((x) => x.id === body.idea_id)?.title ?? '');
      const en = entry(id('en'), day, Number(body.position ?? 1), title, { edit_id: (body.edit_id as string) ?? null, idea_id: (body.idea_id as string) ?? null });
      s.entries.push(en);
      return json(r, en, 201);
    }
    if (seg[0] === 'entries' && seg[1] === 'autofill') {
      const free = s.ideas.filter((i) => !s.entries.some((x) => x.idea_id === i.id));
      free.forEach((i, k) => s.entries.push(entry(id('en'), `2026-11-${String(26 + k).padStart(2, '0')}`, 1, i.title, { idea_id: i.id, draft: true })));
      return json(r, { entries: s.entries });
    }
    if (seg[0] === 'entries' && seg[1] === 'confirm') {
      s.entries.forEach((x) => (x.draft = false));
      return json(r, { entries: s.entries });
    }
    if (seg[0] === 'entries' && seg[1] === 'discard') {
      s.entries = s.entries.filter((x) => !x.draft);
      return json(r, { entries: s.entries });
    }
    if (seg[0] === 'entries' && seg[1]) {
      const en = s.entries.find((x) => x.id === seg[1]);
      if (!en) return fail(r, 404, 'not_found', 'Not found.');
      if (m === 'DELETE') {
        s.entries = s.entries.filter((x) => x !== en);
        return r.fulfill({ status: 204, headers: cors(r) });
      }
      Object.assign(en, body);
      return json(r, en);
    }
    if (sub === '/pillars') {
      s.pillars = (body.days as S['StudioPillar'][]) ?? s.pillars;
      return json(r, list(s.pillars));
    }
    if (sub === '/targets') {
      s.targets = body as Record<string, number>;
      return json(r, s.targets);
    }
    if (sub === '/ideas' && m === 'GET') return json(r, ideaSearch(q));
    if (sub === '/ideas' && m === 'POST') {
      const title = String(body.title ?? '').trim();
      if (!title) return fail(r, 400, 'invalid_title', 'An idea needs a title (1 to 200 characters).');
      if (String(body.body ?? '').length > 8000) return fail(r, 400, 'too_long', 'A field is over its limit.');
      const fp = ideaPrint(title, String(body.hook ?? ''));
      const dup = s.ideas.find((x) => !x.archived && !x.merged_into && ideaPrint(x.title, x.hook) === fp);
      if (dup && !body.keep_both) return fail(r, 409, 'idea_exists', 'You already have this one.', { idea: dup });
      const tags = [...new Set(((body.tags as string[]) ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))];
      const it = idea(id('idea'), title, { ...(body as Partial<S['StudioIdea']>), title, tags, source: (body.source as string) ?? 'manual', created_at: now(), updated_at: now(), made: false });
      s.ideas.unshift(it);
      if (dup) s.ideaLinks.push(link(it.id, 'idea', dup.id, 'duplicate_of'));
      const looks = s.ideas
        .filter((x) => x.id !== it.id && !x.archived && !x.merged_into)
        .map((x) => ({ x, sim: titleSimilarity(x.title, title) }))
        .filter((y) => y.sim >= 0.6)
        .sort((a, b) => b.sim - a.sim)
        .slice(0, 3)
        .map((y) => ({ id: y.x.id, title: y.x.title, similarity: Math.round(y.sim * 1000) / 1000, via: 'trigram' as const }));
      event('idea.saved', it.id, `Idea saved: ${title}`);
      return json(r, { idea: it, looks_like: looks }, 201);
    }
    if (seg[0] === 'ideas' && seg[1]) {
      const it = s.ideas.find((x) => x.id === seg[1]);
      if (!it) return fail(r, 404, 'not_found', 'Not found.');
      if (seg[2] === 'links') {
        if (m === 'GET') return json(r, list(s.ideaLinks.filter((l) => l.idea_id === it.id).map(resolveLink)));
        if (m === 'POST') {
          const l = link(it.id, String(body.kind), String(body.ref), String(body.role));
          s.ideaLinks.push(l);
          return json(r, resolveLink(l), 201);
        }
        if (m === 'DELETE') {
          s.ideaLinks = s.ideaLinks.filter((l) => !(l.idea_id === it.id && l.kind === q.get('kind') && l.ref === q.get('ref') && l.role === q.get('role')));
          return json(r, null, 204);
        }
      }
      if (seg[2] === 'again' && m === 'POST') {
        const again = idea(id('idea'), it.title, { hook: it.hook, body: it.body, tags: it.tags, pillar: it.pillar, captured_from: { kind: 'idea', id: it.id }, created_at: now(), updated_at: now() });
        s.ideas.unshift(again);
        s.ideaLinks.push(link(again.id, 'idea', it.id, 'reused'));
        Object.assign(it, { used_count: it.used_count + 1, last_used_at: now() });
        return json(r, { idea: again }, 201);
      }
      if (seg[2] === 'merge' && m === 'POST') {
        const other = s.ideas.find((x) => x.id === body.into);
        if (!other) return fail(r, 400, 'unknown_idea', 'The idea to merge into doesn\'t exist.');
        if (it.merged_into || other.merged_into) return fail(r, 409, 'already_merged', 'One of these ideas was already merged.');
        const [older, newer] = it.created_at <= other.created_at ? [it, other] : [other, it];
        const add = [`Merged from "${newer.title}".`, newer.hook ? `Hook: ${newer.hook}` : '', newer.body].filter(Boolean).join('\n');
        const notes = older.notes ? `${older.notes}\n\n${add}` : add;
        if (notes.length > 4000) return fail(r, 409, 'merge_too_long', `The merged notes would be ${notes.length} characters, over the 4000 limit. Shorten one idea first.`, { field: 'notes', length: notes.length, limit: 4000 });
        const moved = s.ideaLinks.filter((l) => l.idea_id === newer.id);
        moved.forEach((l) => (l.idea_id = older.id));
        const action = actionRow('studio_merge_ideas', { id: it.id, into: other.id }, 'card', null, true, true, `Ideas merged into ${older.title}.`);
        s.merges.set(action.id, { survivor: older.id, merged: newer.id, notes: older.notes, moved });
        Object.assign(older, { notes, updated_at: now() });
        Object.assign(newer, { merged_into: older.id });
        return json(r, { idea: older, merged: newer.id, action_id: action.id, undo_until: action.undo_until });
      }
      if (seg[2] === 'angles' && m === 'POST' && !seg[3]) {
        if (dep('apify') === 'not_set_up') return fail(r, 503, 'not_configured', 'Apify is not set up.');
        const ar = { id: id('ar'), idea_id: it.id, status: 'researching', angles: [], body: null, picked: null, error: null, created_at: now(), finished_at: null, reads: 0 };
        s.angleRuns.push(ar);
        return json(r, { run_id: ar.id }, 202);
      }
      if (seg[2] === 'angles' && seg[3]) {
        const ar = s.angleRuns.find((x) => x.id === seg[3]);
        if (!ar) return fail(r, 404, 'not_found', 'Not found.');
        if (seg[4] === 'pick') {
          const a = ar.angles[Number(body.angle) - 1];
          Object.assign(ar, { status: 'picked', picked: Number(body.angle), body: a?.hook ?? '' });
          Object.assign(it, { body: `${a?.title}: ${a?.hook}`, updated_at: now() });
          return json(r, ar);
        }
        ar.reads++;
        if (ar.reads >= 2 && ar.status === 'researching') {
          Object.assign(ar, { status: 'ready', finished_at: now(), angles: [1, 2, 3].map((n) => ({ title: `Angle ${n}`, hook: `Hook ${n} for ${it.title}`, why: `It worked for creators ${n}`, sources: [] })) });
        }
        return json(r, ar);
      }
      if (m === 'PATCH') Object.assign(it, body, { updated_at: now() });
      if (seg[2] === 'shoots') it.shoot_ids = [...new Set([...it.shoot_ids, String(body.shoot_id)])];
      return json(r, it);
    }
    if (sub === '/tracker') {
      const sheet = q.get('sheet') === 'posts' ? 'posts' : 'videos';
      const columns = sheet === 'videos' ? [{ key: 'name', label: 'Video', editable: false }, { key: 'stage', label: 'Stage', editable: false }, { key: 'notes', label: 'Notes', editable: true }, { key: 'cta', label: 'CTA', editable: true }] : [{ key: 'platform', label: 'Platform', editable: false }, { key: 'url', label: 'Link', editable: true }, { key: 'views', label: 'Views', editable: true }];
      return json(r, { columns, rows: s.tracker[sheet], next_cursor: null });
    }
    if (sub === '/tracker/cells') {
      const sheet = body.sheet === 'posts' ? 'posts' : 'videos';
      let applied = 0;
      for (const c of (body.cells as { row_id: string; column: string; value: unknown }[]) ?? []) {
        const row = s.tracker[sheet].find((x) => x.id === c.row_id);
        if (row) {
          row[c.column] = c.value;
          applied++;
        }
      }
      return json(r, { applied, rejected: [] });
    }
    if (sub === '/tracker/export') {
      const sheet = q.get('sheet') === 'posts' ? 'posts' : 'videos';
      const rows = s.tracker[sheet];
      const keys = rows.length ? Object.keys(rows[0]!) : [];
      const csv = [keys.join(','), ...rows.map((x) => keys.map((k) => String(x[k] ?? '')).join(','))].join('\n') + '\n';
      return r.fulfill({ status: 200, headers: { ...cors(r), 'content-type': 'text/csv' }, body: csv });
    }
    if (sub === '/team') return json(r, s.team);
    if (sub === '/settings' && m === 'GET') return json(r, s.settings);
    if (sub === '/settings' && m === 'PATCH') {
      Object.assign(s.settings, body, { updated_at: now(), updated_by: ME });
      return json(r, s.settings);
    }
    return fail(r, 404, 'not_found', `No e2e mock for ${m} ${p}`);
  };

  let lastBegin: Json | null = null;
  /**
   * GET /jobs/:id/stream (§5.5): a fresh stream opens with a `snapshot` of
   * the run as it is now; a resumed one (Last-Event-ID) long-polls for what
   * came after. Ids are the run bus's, so a burst arrives in one response.
   */
  const jobStream = async (r: Route, jobId: string, last: string | null) => {
    const rn = s.runs.find((x) => x.job_id === jobId);
    let out = 'retry: 150\n\n';
    if (last == null || last === '') {
      out += `id: ${jseq}\n${rn ? `event: snapshot\ndata: ${JSON.stringify(rn)}\n` : ''}\n`;
    } else {
      const after = Number(last);
      const deadline = Date.now() + 1500;
      let ready = (jobEvents.get(jobId) ?? []).filter((e) => e.id > after);
      while (!ready.length && Date.now() < deadline) {
        await new Promise((res) => setTimeout(res, 50));
        ready = (jobEvents.get(jobId) ?? []).filter((e) => e.id > after);
      }
      out += ready.map((e) => `id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('');
    }
    await r.fulfill({ status: 200, headers: { ...cors(r), 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: `${out}: heartbeat\n\n` }).catch(() => undefined);
  };
  const threadStream = async (r: Route, t: StudioThread, last: string | null) => {
    const after = (e: { id: string }) => {
      if (!last) return true;
      const [a, b] = last.split('.').map(Number);
      const [ea, eb] = e.id.split('.').map(Number);
      return ea! > a! || (ea === a && eb! > (b ?? 0));
    };
    const deadline = Date.now() + 1500;
    let ready: typeof t.events = [];
    while (Date.now() < deadline) {
      // In order, up to the first event not due yet: a later event never overtakes an earlier one (Last-Event-ID would skip it).
      ready = [];
      for (const e of t.events) {
        if (!after(e)) continue;
        if (e.due > Date.now()) break;
        ready.push(e);
      }
      if (ready.length) break;
      await new Promise((res) => setTimeout(res, 50));
    }
    const out = 'retry: 150\n\n' + ready.map((e) => `id: ${e.id}\nevent: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join('') + ': heartbeat\n\n';
    await r.fulfill({ status: 200, headers: { ...cors(r), 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: out }).catch(() => undefined);
  };

  for (const prefix of [P, '/api/v1/fos/threads', '/api/v1/fos/approvals', ...(o.liveEvents ? ['/api/v1/fos/events'] : [])]) {
    await page.route(`${API_URL}${prefix}**`, handle);
  }
  // The fixture posters: the dev server serves them from the web root, a production build (layout, captures) doesn't.
  // Images only: a clip needs the dev server's range requests to seek.
  await page.route('**/tests/fixtures/studio/*.png', (r) => r.fulfill({ path: fileURLToPath(new URL(`../../fixtures/studio/${new URL(r.request().url()).pathname.split('/').pop()}`, import.meta.url)) }));
  return { state: s, lastBegin: () => lastBegin };
}

function cors(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'] ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'content-type, x-csrf-token, x-workspace-id, idempotency-key, last-event-id',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}

// ---- W16 layout states (W09-57): the Studio parity screens ----

// As studioLibrary() in the e2e specs: the fakes on (the model among them), so the composer takes input.
const LIBRARY = { studio: { fixture: 'library' as const, deps: { glassjaw: 'key_saved' } }, fakes: ['llm', 'miosa', 'zernio', 'apify', 'oe', 'drive', 'worker'], welcomeChecked: true } as MockApiOptions;

async function openHistory(page: Page) {
  const b = page.getByTestId('show-chats');
  await b.waitFor();
  if ((await b.getAttribute('aria-pressed')) !== 'true') await b.click();
  await page.getByTestId('history-column').waitFor();
}

async function startThread(page: Page) {
  const box = page.getByRole('textbox', { name: 'Ask Studio' });
  await box.waitFor();
  await box.fill('Show me the Austin reel');
  await box.press('Enter');
  await page.waitForURL(/\/studio\/t\//);
  await page.getByTestId('studio-thread').waitFor();
  await page.locator('[data-slot="agent-thread"]').waitFor();
}

export const layoutStates = {
  chat_empty: { api: LIBRARY, path: '/studio' },
  chat_history_open: { api: LIBRARY, path: '/studio', setup: async (page: Page) => (await startThread(page), await openHistory(page)) },
  chat_thread: { api: LIBRARY, path: '/studio', setup: startThread },
  library_styles: { api: LIBRARY, path: '/studio/library?tab=styles' },
  library_assets: { api: LIBRARY, path: '/studio/library?tab=assets' },
  library_rules: { api: LIBRARY, path: '/studio/library?tab=rules' },
  library_style: { api: LIBRARY, path: '/studio/library/styles/st-talk' },
  queue_running: { api: LIBRARY, path: '/studio/queue' },
  queue_editor: {
    api: LIBRARY,
    path: '/studio/queue',
    setup: async (page: Page) => {
      await page.getByTestId('worker-tile').first().click();
      await page.getByTestId('machine-window').waitFor();
    },
  },
  watch_review: { api: LIBRARY, path: '/studio/videos/e-ready' },
};

/** The empty fixture for W11's data: 'empty' mode (W09-57). */
export const empty = { studio: { fixture: 'empty' as const } };
