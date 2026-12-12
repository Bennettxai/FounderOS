-- GladOS's Studio tables as glados-private origin/main (35231b1b2) creates
-- them, with every column its additive migrations add (lib/glassjaw/
-- styles-store.ts, library-store.ts, store.ts, intake-store.ts;
-- lib/content-hub/store.ts). Read with git show for the fixture's schema
-- only: no GladOS data is here. Triggers on glassjaw_rev are left out.

CREATE TABLE glassjaw_skills (
  slug        TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL,
  version     TEXT NOT NULL,
  body        TEXT NOT NULL,
  synced_at   TEXT NOT NULL,
  removed_at  TEXT
);
CREATE TABLE glassjaw_styles (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT,
  format       TEXT NOT NULL,
  aspect       TEXT NOT NULL,
  skills       TEXT NOT NULL DEFAULT '[]',
  notes        TEXT,
  graded       INTEGER,
  inspiration  TEXT NOT NULL DEFAULT '[]',
  thumb_path   TEXT,
  preview_path TEXT,
  sample_edit  TEXT,
  position     INTEGER NOT NULL DEFAULT 0,
  archived_at  TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'ready',
  version      INTEGER NOT NULL DEFAULT 0,
  demo_edit_id TEXT,
  loop_path    TEXT,
  picker_path  TEXT,
  gate_report  TEXT,
  test_footage TEXT,
  machine      TEXT,
  skill_version TEXT,
  skill_branch TEXT,
  family       TEXT,
  variant      TEXT,
  forked_from  TEXT,
  approved_at  TEXT,
  promoted_at  TEXT,
  promote_note TEXT,
  name_set_by  TEXT
);
CREATE TABLE glassjaw_styles_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE glassjaw_style_sources (
  id             INTEGER PRIMARY KEY,
  style_id       TEXT NOT NULL REFERENCES glassjaw_styles(id),
  kind           TEXT NOT NULL,
  ref            TEXT NOT NULL,
  in_s           REAL,
  out_s          REAL,
  path           TEXT,
  sha256         TEXT,
  duration_s     REAL,
  status         TEXT NOT NULL DEFAULT 'queued',
  reason         TEXT,
  breakdown_path TEXT,
  measures_path  TEXT,
  added_at       TEXT NOT NULL,
  version_added  INTEGER NOT NULL
);
CREATE TABLE glassjaw_edits (
  id               TEXT PRIMARY KEY,
  shoot_id         TEXT,
  video            TEXT NOT NULL,
  name             TEXT NOT NULL,
  format           TEXT,
  brand            TEXT,
  due_on           TEXT,
  stage            TEXT NOT NULL,
  progress         REAL,
  stage_changed_at TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  handoff          TEXT,
  handoff_user     TEXT,
  handoff_at       TEXT,
  main_cut         INTEGER NOT NULL DEFAULT 0,
  kind             TEXT,
  style_id         TEXT
);
CREATE TABLE glassjaw_versions (
  edit_id       TEXT NOT NULL REFERENCES glassjaw_edits(id),
  number        INTEGER NOT NULL,
  video_path    TEXT NOT NULL,
  poster_path   TEXT,
  duration_s    REAL NOT NULL,
  created_at    TEXT NOT NULL,
  seen_at       TEXT,
  rejected_at   TEXT,
  rejected_note TEXT,
  PRIMARY KEY (edit_id, number)
);
CREATE TABLE glassjaw_notes (
  id              INTEGER PRIMARY KEY,
  edit_id         TEXT NOT NULL REFERENCES glassjaw_edits(id),
  version         INTEGER,
  at_ms           INTEGER,
  body            TEXT NOT NULL,
  status          TEXT NOT NULL,
  reason          TEXT,
  request_id      INTEGER,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  scope           TEXT NOT NULL DEFAULT 'edit',
  lesson          TEXT,
  category        TEXT,
  suggested_scope TEXT,
  same_as         TEXT,
  rule_id         INTEGER
);
CREATE TABLE glassjaw_rules (
  id                 INTEGER PRIMARY KEY,
  text               TEXT NOT NULL,
  why                TEXT,
  scope              TEXT NOT NULL,
  edit_id            TEXT,
  style_id           TEXT,
  skill              TEXT,
  category           TEXT NOT NULL,
  kind               TEXT NOT NULL,
  check_json         TEXT,
  hard               INTEGER NOT NULL DEFAULT 0,
  status             TEXT NOT NULL,
  source             TEXT NOT NULL,
  evidence           TEXT NOT NULL DEFAULT '[]',
  fired              INTEGER NOT NULL DEFAULT 0,
  created_by         TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  suggested_scope    TEXT,
  suggested_style_id TEXT,
  dismissed_edits    INTEGER,
  origin_style_id    TEXT,
  origin_version     INTEGER
);
CREATE TABLE glassjaw_rule_events (
  id          INTEGER PRIMARY KEY,
  rule_id     INTEGER NOT NULL,
  at          TEXT NOT NULL,
  actor       TEXT NOT NULL,
  action      TEXT NOT NULL,
  before_json TEXT,
  after_json  TEXT
);
CREATE TABLE glassjaw_assets (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL,
  tags          TEXT NOT NULL DEFAULT '[]',
  drive_path    TEXT,
  md5           TEXT,
  size          INTEGER,
  duration_s    REAL,
  width         INTEGER,
  height        INTEGER,
  alpha         INTEGER,
  blend         TEXT,
  source        TEXT NOT NULL,
  source_url    TEXT,
  note_id       INTEGER,
  license       TEXT,
  preview       TEXT,
  status        TEXT NOT NULL,
  reason        TEXT,
  used_in       TEXT NOT NULL DEFAULT '[]',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  upload_id     TEXT,
  kind_hint     TEXT,
  ban_rule_id   INTEGER,
  matched_title TEXT
);
CREATE TABLE cc_ideas (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  day         TEXT,
  pillar      TEXT,
  hook        TEXT,
  body        TEXT,
  format      TEXT,
  cta         TEXT,
  tam         TEXT,
  type        TEXT NOT NULL DEFAULT 'main',
  length_s    INTEGER,
  platforms   TEXT NOT NULL DEFAULT '[]',
  notes       TEXT,
  shoot_id    TEXT,
  footage_url TEXT,
  piece_id    TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  archived_at TEXT
);
CREATE TABLE cc_idea_shoots (
  idea_id    INTEGER NOT NULL,
  shoot_id   TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (idea_id, shoot_id)
);
CREATE TABLE cc_entries (
  id         INTEGER PRIMARY KEY,
  day        TEXT NOT NULL,
  position   INTEGER NOT NULL,
  piece_id   TEXT,
  idea_id    INTEGER,
  platforms  TEXT NOT NULL DEFAULT '["instagram","facebook"]',
  time       TEXT,
  draft      INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (piece_id IS NOT NULL OR idea_id IS NOT NULL)
);
CREATE TABLE cc_angle_runs (
  id           INTEGER PRIMARY KEY,
  idea_id      INTEGER NOT NULL,
  status       TEXT NOT NULL,
  step_note    TEXT,
  pool         INTEGER NOT NULL DEFAULT 0,
  searched     INTEGER NOT NULL DEFAULT 0,
  angles_json  TEXT NOT NULL DEFAULT '[]',
  dropped_json TEXT NOT NULL DEFAULT '[]',
  picked       TEXT,
  hook_index   INTEGER,
  error        TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE TABLE cc_links (
  piece_id  TEXT NOT NULL,
  source    TEXT NOT NULL,
  ref       TEXT NOT NULL,
  label     TEXT,
  linked_by TEXT NOT NULL,
  PRIMARY KEY (piece_id, source, ref)
);
-- Not read by the import: a stand-in for everything else in glados.db.
CREATE TABLE crm_contacts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT);
