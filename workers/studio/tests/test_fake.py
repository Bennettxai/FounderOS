"""M02-W09 (unit level): every 6.16 scenario against the recorded-contract mock. The Go-backed run of the same
fake is the end-to-end test in workers/studio/e2e."""

import threading
import time

import pytest

from fos_worker import doctor, fake
from fos_worker.fake import FakeJob, FakeWorker
from fos_worker.progress import PHASES
from fos_worker.protocol import Client

NOTES = [{"id": "aaaaaaaa-0000-0000-0000-00000000000%d" % i, "at_ms": i * 1000 or None, "body": f"note {i}"} for i in range(3)]


def run(mock, worker, scenario, kind="revise", cancel=None, **jobkw):
    _, c = worker
    job = mock.add_job(kind, notes=[dict(n) for n in NOTES] if kind == "revise" else [], **jobkw)
    claim = c.claim(job["id"])
    res = FakeJob(c, claim, scenario, tick=0.005, cancelled=cancel or (lambda: False)).run()
    return claim, res, mock.runs[claim["run_id"]]


def test_ok_walks_every_phase_and_registers_v1(mock, worker):
    claim, res, run_ = run(mock, worker, "ok")
    assert res.status == "done"
    assert [s[0] for s in run_["steps"]] == PHASES
    frames = [e for e in run_["events"] if e.get("unit") == "frames"]
    assert frames[-1]["done"] == 1260 and frames[-1]["total"] == 1260 and len(frames[-1]["segments"]) == 12
    v = mock.versions[-1]
    assert v["edit_id"] == claim["edit_id"] and v["number"] == 1 and v["duration_s"] == 1.0
    assert v["preview_upload_id"] and v["poster_upload_id"] and len(v["segments"]) == 12
    assert [r["status"] for r in mock.revisions] == ["fixing"] * 3 + ["fixed"] * 3
    assert {s["slug"] for s in mock.skills} == {"fos-fixture-cut", "fos-fixture-feel"}


def test_notes_mixed_one_cant_do(mock, worker):
    _, res, _ = run(mock, worker, "notes_mixed")
    final = [r for r in mock.revisions if r["status"] != "fixing"]
    assert res.status == "done"
    assert [r["status"] for r in final] == ["cant_do", "fixed", "fixed"] and final[0]["reason"]


def test_fail_at_phase(mock, worker):
    _, res, run_ = run(mock, worker, "fail_at:conform")
    assert res.status == "failed" and res.reason == "The fake worker failed at conform."
    assert run_["steps"][-1][0] == "grade plan"


def test_cancel_stops_at_conform(mock, worker):
    flag = threading.Event()

    def cancel_at_conform():
        for _ in range(1000):
            if any(r["steps"][-1:] == [("conform", 6)] for r in list(mock.runs.values())):
                flag.set()
                return
            time.sleep(0.01)

    threading.Thread(target=cancel_at_conform, daemon=True).start()
    _, res, run_ = run(mock, worker, "cancel", cancel=flag.is_set)
    assert res.status == "cancelled" and run_["steps"][-1][0] == "conform"


def test_ask_waits_for_the_answer(mock, worker):
    def answer():
        for _ in range(500):
            for r in mock.runs.values():
                if r.get("question"):
                    r["answer"] = "approve"
                    return
            time.sleep(0.01)

    threading.Thread(target=answer).start()
    _, res, run_ = run(mock, worker, "ask")
    assert res.status == "done" and run_["question"] == "Use the wide take for the hook?"


def test_throttle_burst_gets_dropped_and_still_finishes(mock, worker):
    _, res, _ = run(mock, worker, "throttle_burst")
    assert res.status == "done" and mock.throttled >= 20


def test_footage_index_posts_shots_keyframes_sheet_transcript(mock, worker):
    clip = "cccccccc-0000-0000-0000-000000000001"
    _, res, _ = run(mock, worker, "ok", kind="footage_index", edit_id=None,
                    inputs=[{"clip_id": clip, "filename": "C4934.MP4", "sha256": None, "size_bytes": 1, "url": "/x"}])
    assert res.status == "done"
    ix = mock.index[-1]
    assert ix["clip_id"] == clip and len(ix["shots"]) == 3 and all(len(s["keyframe_upload_ids"]) == 3 for s in ix["shots"])
    assert all(s["t_out_ms"] - s["t_in_ms"] <= 20000 for s in ix["shots"]) and len(ix["sheet_upload_ids"]) == 1 and ix["transcript"]


def test_photo_gives_one_thumb(mock, worker):
    clip = "cccccccc-0000-0000-0000-000000000002"
    _, res, _ = run(mock, worker, "ok", kind="footage_index", edit_id=None,
                    inputs=[{"clip_id": clip, "filename": "IMG_5316.JPG", "url": "/x"}])
    assert res.status == "done" and mock.index[-1]["photo"]["thumb_upload_id"] and "shots" not in mock.index[-1]


def standalone(mock, scenario, caps=None):
    token = mock.worker("Fake Mac", caps=tuple(caps or ("edit", "render", "train")))
    c = Client(mock.url, token, backoff=0.001, sleep=lambda _s: None)
    w = FakeWorker(c, scenario, caps=caps, beat_s=0.05, poll_s=0.05, tick=0.005, once=True, log=lambda _m: None)
    return token, w


def test_standalone_fake_beats_claims_and_finishes(mock):
    job = mock.add_job("start_edit")
    token, w = standalone(mock, "ok")
    t = threading.Thread(target=w.serve, daemon=True)
    t.start()
    t.join(20)
    assert mock.jobs[job["id"]]["status"] == "done"
    beat = [b for b in mock.beats if b["_worker"] == "Fake Mac"][0]
    assert beat["bundle_version"] == "fake-0.1.0" and beat["self_check"] == {"ok": True, "failing": []}
    assert any(b["running_job_id"] == job["id"] for b in mock.beats)


def test_standalone_cancel_from_the_poll(mock):
    job = mock.add_job("start_edit")
    token, w = standalone(mock, "cancel")
    t = threading.Thread(target=w.serve, daemon=True)
    t.start()
    for _ in range(400):
        if mock.jobs[job["id"]]["status"] == "running" and mock.runs.get(mock.jobs[job["id"]]["run_id"], {}).get("steps", [])[-1:] == [("conform", 6)]:
            break
        time.sleep(0.01)
    mock.jobs[job["id"]]["cancel"] = True
    t.join(20)
    assert mock.jobs[job["id"]]["status"] == "cancelled"


def test_standalone_offline_mid_job_goes_quiet(mock):
    job = mock.add_job("start_edit")
    token, w = standalone(mock, "offline_mid_job")
    threading.Thread(target=w.serve, daemon=True).start()
    for _ in range(400):
        if w.quiet.is_set():
            break
        time.sleep(0.01)
    assert w.quiet.is_set() and mock.jobs[job["id"]]["status"] == "running"
    n = len(mock.beats)
    time.sleep(0.3)
    assert len(mock.beats) == n  # no more beats: Go's stale sweep requeues it after 120 s
    w.stop.set()


def test_standalone_behind_then_updates(mock):
    mock.update = "fake-0.1.0"
    token, w = standalone(mock, "behind")
    w.beat()
    assert mock.beats[-1]["bundle_version"] == "fake-0.0.0"
    mock.add_job("start_edit")
    t = threading.Thread(target=w.serve, daemon=True)
    t.start()
    t.join(20)
    assert mock.beats[-1]["bundle_version"] == "fake-0.1.0"


def test_standalone_selfcheck_fail_reports_failing(mock):
    token, w = standalone(mock, "selfcheck_fail")
    w.beat()
    b = mock.beats[-1]
    assert b["self_check"] == {"ok": False, "failing": ["ffmpeg"]} and "render" not in b["caps"]


@pytest.mark.parametrize("s", ["ok", "slow", "fail_at:upload", "ask", "cancel", "offline_mid_job", "behind", "selfcheck_fail",
                               "grade_cloud", "grade_mac", "notes_mixed", "throttle_burst"])
def test_every_scenario_name_is_known(s):
    assert fake.valid_scenario(s) and not fake.valid_scenario("nope") and not fake.valid_scenario("fail_at:nowhere")
    assert doctor.fake(s)["version"].startswith("fake-")
