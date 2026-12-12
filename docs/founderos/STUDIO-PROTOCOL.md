# Studio protocol summary

Recorded 2026-11-23 from the Studio backend builder, contract commit `067ca1a`. The source of truth is `docs/founderos/openapi/studio.yaml`. This file is a map of it.

## Routes

| Prefix | Ops | Auth |
|---|---|---|
| `/api/v1/fos/studio/**` | 104 | Session plus `X-Workspace-ID` |
| `/api/v1/fos-worker/studio/**` | 22 | M06 machine token |

## Worker access

A machine can use the worker protocol only when both of these are true:
- It's an M06 machine with role `studio_worker`, created with `POST /api/v1/fos/compute/machines`.
- It has a Studio profile, created with `POST /api/v1/fos/studio/workers {computer_id, can_grade}`.

Without both, every worker route answers 404 `not_a_studio_worker`.

## Worker loop (`/api/v1/fos-worker/studio`)

1. **Poll for work.** `GET /jobs?queue=1` returns `{jobs, paused, cancel[], update?, poll_every_s: 10}`.
2. **Claim a job.** `POST /jobs/:id/claim` returns a `ClaimPayload`, `{job: {...}}`. The job object carries:
   - identity: `id`, `ref`, `kind`, `run_id`
   - the edit's content: `notes` (the job's own), `shots`, `style`, `skills`, `brief`, `idea`
   - files: `inputs` (signed URLs), `handoff`, `assets`
3. **Report progress.** `POST /progress` takes:
   - required: `job_id` or `run_id`, `phase`, `phase_index`, `phase_count`
   - optional: `unit`, `done`, `total`, `message`, `segments[{poster_upload_id, frames}]`, `ask`

   More than 2 updates a second returns 429 `progress_throttled`. A step change always gets through.
4. **Update a revision note.** `PATCH /revisions/:note_id {status: fixing|fixed|cant_do, reason}`.
5. **Upload a file in parts.**
   1. `POST /uploads {name, size_bytes, content_type}` returns `{id, chunk_bytes: 52428800, parts_total}`.
   2. `PUT /uploads/:id/parts/:n` sends the raw bytes of part n.
   3. `POST /uploads/:id/complete` finishes it.
6. **Register a version.** `POST /versions` takes:
   - required: `edit_id`, `number`, `video_upload_id`, `duration_s`
   - optional: `poster_upload_id`, `preview_upload_id`, `segments`, `job_id`
7. **Finish the job.** `POST /jobs/:id/finish {status: done|failed|cancelled, reason, usage: {claude_session_s}}`. It's idempotent.

## Grade handoff

- **Request a grade.** `POST /jobs {kind: grade, parent_id, job_upload_id?}`.
- **Follow it.** `GET /jobs/:id`.
- **Get the result.** `GET /jobs/:id/inputs` includes `handoff.graded_url` once the grade is done.

## Other worker routes

- `POST /skills`: sync skills.
- `GET /bundle`: answers 302 to the editor bundle.

## Streams (session side)

| Stream | Events |
|---|---|
| `GET /api/v1/fos/studio/jobs/:id/stream` | `snapshot`, `status`, `step`, `progress`, `segments`, `question`, `answer`, `outcome` |
| `GET /api/v1/fos/studio/queue/stream` | `run`, `queue` |

## Chat cards

Studio cards arrive in the thread as system or receipt messages. Their parts are:
- `{type: "tool", tool: "studio_*", card: {kind, ...}}`
- `{type: "receipt", action_id, tool, ok, summary, undo_until?}`

The web app renders them through M05's `registerToolRenderer`.
