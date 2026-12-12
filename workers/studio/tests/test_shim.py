"""M02-W04: each shim translation row, the uuid <-> ref round trip, 50 MB parts, 410 for board-sync routes."""

import json
import urllib.error
import urllib.request

import pytest

from fos_worker.library import Library
from fos_worker.progress import Reporter
from fos_worker.protocol import CHUNK_BYTES
from fos_worker.shim import Shim, phases_for

NOTE = "aaaaaaaa-0000-0000-0000-000000000001"
FIXT = __import__("pathlib").Path(__file__).resolve().parents[1] / "fixtures"


@pytest.fixture
def setup(mock, worker, tmp_path):
    token, c = worker
    job = mock.add_job("revise", notes=[{"id": NOTE, "at_ms": 14000, "body": "Swap the shot"}])
    claim = c.claim(job["id"])
    lib = Library("ws", tmp_path / "library").prepare()
    rep = Reporter(c, job_id=claim["id"], run_id=claim["run_id"], phases=phases_for(claim["kind"]), min_interval=0.0)
    shim = Shim(c, claim, lib, rep, work=tmp_path / "work")
    (tmp_path / "work").mkdir()
    shim.start()
    yield mock, c, claim, shim, lib
    shim.stop()


def call(shim, method, route, body=None, token=None):
    req = urllib.request.Request(f"{shim.url}/api/webhooks/glassjaw/{route}", method=method,
                                 data=None if body is None else json.dumps(body).encode(),
                                 headers={"authorization": f"Bearer {token or shim.token}", "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"{}")


def test_binds_loopback_and_needs_the_session_token(setup):
    mock, c, claim, shim, lib = setup
    assert shim.url.startswith("http://127.0.0.1:")
    assert call(shim, "POST", "heartbeat", {"ready": True}, token="wrong")[0] == 401
    assert call(shim, "POST", "heartbeat", {"version": "glassjaw-live", "ready": True}) == (200, {"ok": True})
    assert shim.smoke_ready
    assert not any(p.endswith("/heartbeat") for m, p, b, a in mock.calls)  # answered locally


def test_board_sync_routes_are_gone(setup):
    *_, shim, _lib = setup
    for method, route in (("POST", "shoots"), ("POST", "import"), ("GET", "requests?queue=1"), ("GET", "requests?status=picked_up")):
        st, body = call(shim, method, route, {} if method == "POST" else None)
        assert st == 410 and body["error"] == "not used under FounderOS", route


def test_progress_maps_phases_and_ref(setup):
    mock, c, claim, shim, lib = setup
    run = mock.runs[claim["run_id"]]
    ev = {"runId": "glados-abc", "requestId": claim["ref"], "origin": "glados", "kind": "revise"}
    assert call(shim, "POST", "progress", {**ev, "phase": "starting", "phaseIndex": 1, "phaseCount": 1})[0] == 200
    call(shim, "POST", "progress", {**ev, "phase": "transcribe", "phaseIndex": 2, "phaseCount": 3})
    call(shim, "POST", "progress", {**ev, "phase": "takes", "phaseIndex": 3, "phaseCount": 3})
    call(shim, "POST", "progress", {**ev, "phase": "final", "phaseIndex": 1, "phaseCount": 1, "unit": "frames", "done": 300, "total": 1260})
    call(shim, "POST", "progress", {**ev, "phase": "master", "phaseIndex": 1, "phaseCount": 1})
    # glassjaw's "starting" opens the first phase; its own phase numbers are ignored.
    assert run["steps"] == [("ingest", 1), ("transcribe", 2), ("plan cut", 3), ("motion render", 7), ("audio master", 8)]
    frames = [e for e in run["events"] if e.get("unit") == "frames"]
    assert frames and frames[-1]["done"] == 300 and frames[-1]["total"] == 1260 and frames[-1]["phase_count"] == 10
    assert all(e["run_id"] == claim["run_id"] for e in run["events"])  # glassjaw's own run id never reaches Go
    st, body = call(shim, "POST", "progress", {**ev, "requestId": 999, "phase": "cut"})
    assert st == 400 and "isn't the job running here" in body["error"]


def test_progress_answer_reads_the_run(setup):
    mock, c, claim, shim, lib = setup
    mock.runs[claim["run_id"]]["question"] = "Use the wide take?"
    mock.runs[claim["run_id"]]["answer"] = "approve"
    st, body = call(shim, "GET", "progress?runId=glados-abc")
    assert st == 200 and body["question"] == "Use the wide take?" and body["answer"] == "approve"


def test_queue_join(setup):
    mock, c, claim, shim, lib = setup
    assert call(shim, "POST", "queue/join", {"runId": "glados-x", "editId": "SAMPLE", "label": "SAMPLE", "kind": "rerender"})[0] == 200
    assert mock.joins[-1] == {"label": "SAMPLE", "kind": "rerender", "edit_id": claim["edit_id"]}


def test_requests_get_and_patch_round_trip_the_ref(setup):
    mock, c, claim, shim, lib = setup
    st, body = call(shim, "GET", f"requests/{claim['ref']}")
    assert st == 200 and body["id"] == claim["ref"] and body["status"] == "picked_up"
    assert call(shim, "GET", "requests/7")[0] == 404
    assert call(shim, "PATCH", f"requests/{claim['ref']}", {"status": "picked_up", "reason": "Restoring files from storage"})[0] == 200
    assert mock.status_lines[-1] == (claim["id"], "Restoring files from storage")
    st, body = call(shim, "PATCH", f"requests/{claim['ref']}", {"status": "done"})
    assert st == 200 and body["status"] == "done"
    assert mock.finishes[-1] == (claim["id"], {"status": "done"})
    assert shim.finished == ("done", None)


def test_notes_are_the_claims_own(setup):
    mock, c, claim, shim, lib = setup
    st, body = call(shim, "GET", "notes?status=new")
    assert st == 200 and body["notes"] == [{"id": NOTE, "editId": claim["edit_id"], "requestId": claim["ref"], "atMs": 14000,
                                           "body": "Swap the shot", "status": "new"}]
    assert call(shim, "PATCH", f"notes/{NOTE}", {"status": "fixing"})[0] == 200
    assert call(shim, "PATCH", "notes/bbbbbbbb-0000-0000-0000-000000000009", {"status": "fixed"})[0] == 404
    assert call(shim, "PATCH", f"notes/{NOTE}", {"status": "cant_do"})[0] == 400  # Go: cant_do needs a reason
    assert call(shim, "PATCH", f"notes/{NOTE}", {"status": "cant_do", "reason": "The shot isn't in the footage"})[0] == 200
    assert [r["status"] for r in mock.revisions] == ["fixing", "cant_do"]


def test_versions_upload_in_50mb_parts_with_preview(setup):
    mock, c, claim, shim, lib = setup
    finals = lib.root / "04 Finals"
    big = finals / "AUSTIN-v2.mp4"
    with open(big, "wb") as fh:
        fh.truncate(60 * 1024 * 1024)  # not a real video: the preview is skipped, the poster comes from posterPath
    (finals / "AUSTIN-v2.jpg").write_bytes((FIXT / "poster.jpg").read_bytes())
    st, body = call(shim, "POST", "versions", {"editId": "SAMPLE-H1B2", "number": 2, "videoPath": "04 Finals/AUSTIN-v2.mp4",
                                               "posterPath": "04 Finals/AUSTIN-v2.jpg", "durationS": 41.5})
    assert st == 201, body
    v = mock.versions[-1]
    assert v["edit_id"] == claim["edit_id"] and v["number"] == 2 and v["duration_s"] == 41.5 and v["job_id"] == claim["id"]
    assert mock.uploads[v["video_upload_id"]]["part_sizes"] == [CHUNK_BYTES, 60 * 1024 * 1024 - CHUNK_BYTES]
    assert "poster_upload_id" in v and shim.versions == [2]


def test_versions_make_preview_and_find_the_next_number(setup):
    mock, c, claim, shim, lib = setup
    (lib.root / "04 Finals" / "v.mp4").write_bytes((FIXT / "v1.mp4").read_bytes())
    mock.versions.append({"edit_id": claim["edit_id"], "number": 1})
    st, body = call(shim, "POST", "versions", {"editId": "x", "videoPath": "04 Finals/v.mp4"})
    assert st == 201 and body["number"] == 2
    v = mock.versions[-1]
    assert v["duration_s"] > 0.9 and v.get("preview_upload_id") and v.get("poster_upload_id")


def test_versions_refuse_paths_outside_the_library(setup):
    *_, shim, lib = setup
    st, body = call(shim, "POST", "versions", {"editId": "x", "number": 1, "videoPath": "../../etc/hosts", "durationS": 1})
    assert st == 400 and "outside the library" in body["error"]


def test_stage_and_edits_patch_the_edit(setup):
    mock, c, claim, shim, lib = setup
    call(shim, "POST", "stage", {"editId": "SAMPLE", "stage": "editing", "progress": 0.4})
    call(shim, "POST", "edits", {"id": "SAMPLE", "name": "Austin night walk"})
    assert mock.edit_patches[-2] == {"id": claim["edit_id"], "stage": "in_edit", "progress": 0.4}
    assert mock.edit_patches[-1] == {"id": claim["edit_id"], "name": "Austin night walk"}


def test_grade_request_uploads_job_tgz_and_maps_a_new_ref(setup):
    mock, c, claim, shim, lib = setup
    jd = lib.handoff_dir("SAMPLE-H1B2", "job")
    jd.mkdir(parents=True)
    (jd / "edl.json").write_text("[]")
    (jd / "renders").mkdir()
    (jd / "renders" / "big.mov").write_text("never sent")
    st, body = call(shim, "POST", "requests", {"kind": "grade", "parentId": claim["ref"], "ask": "job SAMPLE-H1B2"})
    assert st == 201 and body["status"] == "new"
    grade = next(j for j in mock.jobs.values() if j["kind"] == "grade")
    assert body["id"] == grade["ref"] != claim["ref"] and mock.jobs[claim["id"]]["hold"] == "grade"
    import io
    import tarfile
    names = tarfile.open(fileobj=io.BytesIO(mock.media[mock.uploads[grade["job_upload_id"]]["key"]])).getnames()
    assert "edl.json" in names and not any(n.startswith("renders") for n in names)
    st, body = call(shim, "GET", f"requests/{grade['ref']}")
    assert st == 200 and body["status"] == "new"
