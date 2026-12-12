"""The fake worker (spec/modules/M02-studio.md 6.16).

It uses the same protocol client as the real adapter and walks a claimed job
through every phase: ingest, transcribe, plan cut, cut QA, grade plan,
conform, motion render (frames 0 to 1260 with 12 segments), audio master,
upload and register. It marks the job's notes fixing then fixed, uploads the
1 s fixture video, poster and preview, and registers the version.

Scenarios: ok, slow, fail_at:<phase>, ask, cancel, offline_mid_job, behind,
selfcheck_fail, grade_cloud + grade_mac (two processes), notes_mixed,
throttle_burst.

Two ways to run it:
  - under the Go watcher: `fos-worker run --job <id>` with FOS_WORKER_FAKE set
    (the watcher beats, claims and finishes);
  - standalone: `fos-worker fake --scenario <s>`, which also beats on M06's
    heartbeat, polls, claims and finishes (the Playwright helper's process).
"""

from __future__ import annotations

import json
import os
import platform as _platform
import socket
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from fos_worker import doctor, handoff, progress, skills
from fos_worker.library import Library
from fos_worker.protocol import Client, ProtocolError

FIXTURES = Path(os.environ.get("FOS_WORKER_FIXTURES") or Path(__file__).resolve().parent.parent / "fixtures")
SCENARIOS = ("ok", "slow", "fail_at:", "ask", "cancel", "offline_mid_job", "behind", "selfcheck_fail", "grade_cloud",
             "grade_mac", "notes_mixed", "throttle_burst")
EDIT_KINDS = ("start_edit", "revise", "rerender", "smoke")
RENDER_FRAMES = 1260
SEGMENTS = 12


class Cancelled(Exception):
    pass


class Offline(Exception):
    """offline_mid_job: the machine goes quiet mid-job."""


@dataclass
class Result:
    status: str
    reason: str | None = None
    claude_session_s: float | None = None

    def as_dict(self) -> dict:
        return {k: v for k, v in {"status": self.status, "reason": self.reason, "claude_session_s": self.claude_session_s}.items() if v is not None}


def valid_scenario(s: str) -> bool:
    return s in SCENARIOS or (s.startswith("fail_at:") and s[8:] in progress.PHASES + ["fetch job", "grade", "hand back"])


_synced = False


def sync_fixture_skills(client: Client) -> dict | None:
    global _synced
    if _synced:
        return None
    _synced = True
    return client.skills_sync(skills.manifest(FIXTURES / "skills"))


class FakeJob:
    def __init__(self, client: Client, job: dict, scenario: str, *, tick: float = 0.05, sleep: Callable[[float], None] = time.sleep,
                 cancelled: Callable[[], bool] = lambda: False, work: Path | None = None, log: Callable[[str], None] | None = None):
        self.client, self.job, self.scenario = client, job, scenario or "ok"
        self.tick = tick * (10 if self.scenario == "slow" else 1)
        self.sleep, self.cancelled = sleep, cancelled
        self.work = Path(work or tempfile.mkdtemp(prefix="fos-fake-"))
        self.log = log or (lambda _m: None)
        phases = handoff_phases() if job.get("kind") == "grade" else None
        self.rep = progress.Reporter(client, job_id=job["id"], run_id=job.get("run_id"), phases=phases)

    # ---------- helpers ----------
    def _wait(self, secs: float | None = None) -> None:
        self.sleep(self.tick if secs is None else secs)
        if self.cancelled():
            raise Cancelled()

    def _phase(self, name: str, message: str | None = None) -> None:
        if self.cancelled():
            raise Cancelled()
        if self.scenario == f"fail_at:{name}":
            raise RuntimeError(f"The fake worker failed at {name}.")
        self.rep.step(name, message)

    def _mark(self, status: str) -> None:
        notes = self.job.get("notes") or []
        for i, n in enumerate(notes):
            st, reason = status, None
            if status == "fixed" and self.scenario == "notes_mixed" and i == 0:
                st, reason = "cant_do", "The fake worker can't do this one."
            try:
                self.client.revision(n["id"], st, reason)
            except ProtocolError as e:
                self.log(f"note {n['id']}: {e.code or e.status}")

    # ---------- the walks ----------
    def run(self) -> Result:
        kind = self.job.get("kind")
        try:
            if kind in EDIT_KINDS:
                self.edit()
            elif kind == "grade":
                self.grade()
            elif kind == "footage_index":
                self.index()
            else:
                self.train()
            self.rep.flush()
            return Result("done")
        except Cancelled:
            self.rep.flush()
            return Result("cancelled", "stopped by a cancel")
        except Offline:
            raise
        except handoff.HandoffError as e:
            return Result("failed", str(e)[:300])
        except RuntimeError as e:
            return Result("failed", str(e)[:300])
        except ProtocolError as e:
            return Result("failed", f"FounderOS refused a step: {e.message or e.code or e.status}"[:300])

    def edit(self) -> None:
        j = self.job
        try:
            sync_fixture_skills(self.client)
        except ProtocolError as e:
            self.log(f"skills sync: {e.code or e.status}")
        if j.get("edit_id"):
            try:
                self.client.edit_patch(j["edit_id"], stage="in_edit", progress=0.0)
            except ProtocolError as e:
                self.log(f"edit stage: {e.code or e.status}")
        self._phase("ingest", "Copying the footage")
        n = max(1, len(j.get("inputs") or []))
        for i in range(n + 1):
            self.rep.update("steps", i, n)
            self._wait()
        self._phase("transcribe")
        for s in range(0, 61, 15):
            self.rep.update("seconds", s, 60)
            self._wait()
        if self.scenario == "offline_mid_job":
            raise Offline()
        self._phase("plan cut", "Planning the cut")
        self._mark("fixing")
        if self.scenario == "ask":
            self.ask("Use the wide take for the hook?")
        self._wait()
        self._phase("cut QA")
        self._wait()
        self._phase("grade plan")
        if self.scenario == "grade_cloud" and not j.get("graded") and not j.get("skip_grade"):
            self.handoff_to_mac()
        self._wait()
        self._phase("conform")
        if self.scenario == "cancel":
            deadline = time.monotonic() + 600
            while time.monotonic() < deadline:
                self._wait(max(self.tick, 0.05))
            raise RuntimeError("The fake worker waited 10 minutes for a cancel that never came.")
        self._wait()
        self._phase("motion render", "Rendering graphics")
        poster_id = self.client.upload(FIXTURES / "poster.jpg", "poster.jpg", "image/jpeg")
        per = RENDER_FRAMES // SEGMENTS
        segs = [{"poster_upload_id": poster_id, "frames": per} for _ in range(SEGMENTS)]
        if self.scenario == "throttle_burst":
            for f in range(0, 30):
                self.rep.update("frames", f, RENDER_FRAMES, force=True)
        for k in range(SEGMENTS + 1):
            self.rep.update("frames", k * per, RENDER_FRAMES, segments=segs[:k] if k else None)
            self._wait()
        self.rep.update("frames", RENDER_FRAMES, RENDER_FRAMES, segments=segs)
        self.rep.flush(wait=True, sleep=self.sleep)
        self._phase("audio master")
        for pct in (0, 50, 100):
            self.rep.update("percent", pct, 100)
            self._wait()
        self._phase("upload", "Uploading v1")
        video = FIXTURES / "v1.mp4"
        size = video.stat().st_size
        self.rep.update("bytes", 0, size)
        vid = self.client.upload(video, "v1.mp4", "video/mp4")
        prv = self.client.upload(FIXTURES / "preview.mp4", "v1.preview.mp4", "video/mp4")
        self.rep.update("bytes", size, size)
        self._phase("register")
        if j.get("edit_id"):
            n = int(j.get("latest_version") or 0) + 1  # Go sends the edit's latest version; 409 still steps on
            while True:
                try:
                    v = self.client.version(j["edit_id"], n, vid, 1.0, poster_upload_id=poster_id, preview_upload_id=prv,
                                            segments=segs, job_id=j["id"])
                    self.log(f"registered v{v.get('number', n)}")
                    break
                except ProtocolError as e:
                    if e.code == "version_exists" and n < 200:
                        n += 1
                        continue
                    raise
        self._mark("fixed")

    def ask(self, question: str) -> None:
        if not self.rep.ask(question, sleep=self.sleep):
            raise RuntimeError("FounderOS didn't take the run question.")
        run_id = self.job.get("run_id")
        deadline = time.monotonic() + 600
        while run_id and time.monotonic() < deadline:
            r = self.client.run(run_id)
            if r.get("answer"):
                self.rep.note(f"Answered: {r['answer']}", sleep=self.sleep)
                return
            self._wait(max(self.tick * 4, 0.2))
        raise RuntimeError("Nobody answered the run question in 10 minutes.")

    def handoff_to_mac(self) -> None:
        lib = Library(self.job["id"], self.work / "library").prepare()
        name = f"fake-{str(self.job['id'])[:8]}"
        d = lib.handoff_dir(name, "job")
        d.mkdir(parents=True, exist_ok=True)
        (d / "job.json").write_text(json.dumps({"job": name, "edl": [{"src": "v1.mp4", "in": 0, "out": 1}]}))
        self.rep.note("Handing the grade to a Mac", sleep=self.sleep)
        g = handoff.request_grade(self.client, lib, self.job["id"], name, self.work)
        handoff.wait_grade(self.client, g["id"], poll_s=max(self.tick * 4, 0.2), sleep=self.sleep, stop=self.cancelled)
        handoff.pull_graded(self.client, lib, self.job["id"], name, self.work)
        if not any(lib.handoff_dir(name, "graded").iterdir()):
            raise handoff.HandoffError("graded.tgz was empty")

    def grade(self) -> None:
        lib = Library(self.job["id"], self.work / "library").prepare()
        name = handoff.job_name_from_ask(self.job.get("ask"), str(self.job.get("parent_id") or self.job["id"]))
        self._phase("fetch job", "Pulling the job from the cloud worker")
        if (self.job.get("handoff") or {}).get("job_url"):
            handoff.fetch_job(self.client, lib, self.job["handoff"], name, self.work)
        self._phase("grade", "Grading in Resolve")
        for pct in (0, 25, 50, 75, 100):
            self.rep.update("percent", pct, 100)
            self._wait()
        self._phase("hand back", "Sending the graded clips back")
        g = lib.handoff_dir(name, "graded")
        g.mkdir(parents=True, exist_ok=True)
        (g / "clip-graded.mp4").write_bytes((FIXTURES / "v1.mp4").read_bytes())
        handoff.push_graded(self.client, lib, self.job.get("handoff") or {}, name, self.work)

    def index(self) -> None:
        inputs = self.job.get("inputs") or []
        if not inputs:
            raise RuntimeError("The footage job carries no clip.")
        clip = inputs[0]
        fx = json.loads((FIXTURES / "shots.json").read_text())
        rep = self.rep
        rep.phases = ["probe", "shots", "keyframes", "transcript", "sheets", "register"]
        self._phase("probe")
        probe = dict(fx["probe"], sha256=clip.get("sha256"))
        if str(clip.get("filename") or "").lower().endswith((".jpg", ".jpeg", ".png", ".heic")):
            thumb = self.client.upload(FIXTURES / "poster.jpg", "thumb.jpg", "image/jpeg")
            self._phase("register")
            self.client.footage_index(clip["clip_id"], {"probe": probe, "photo": {"thumb_upload_id": thumb}})
            return
        self._phase("shots")
        shots = []
        self._phase("keyframes")
        for i, s in enumerate(fx["shots"]):
            ids = [self.client.upload(FIXTURES / "poster.jpg", f"k{k}.jpg", "image/jpeg") for k in range(3)]
            shots.append({"t_in_ms": s["t_in_ms"], "t_out_ms": s["t_out_ms"], "keyframe_upload_ids": ids})
            rep.update("steps", i + 1, len(fx["shots"]))
        self._phase("transcript")
        self._phase("sheets")
        sheet = self.client.upload(FIXTURES / "poster.jpg", "sheet-1.jpg", "image/jpeg")
        self._phase("register")
        self.client.footage_index(clip["clip_id"], {"probe": probe, "shots": shots, "transcript": fx["transcript"], "sheet_upload_ids": [sheet]})

    def train(self) -> None:
        """skill_train / skill_revise: each source reported fetched (the fixture's length), the fixture as the
        demo version, the demo sent for review. Nothing is downloaded and no model runs."""
        j = self.job
        self.rep.phases = ["fetch sources", "demo edit", "register"]
        self._phase("fetch sources")
        sources = j.get("sources") or []
        for n, src in enumerate(sources):
            self.client.style_source(str(src["id"]), "fetching")
            self.client.style_source(str(src["id"]), "fetched", duration_s=1.0)
            self.rep.update("steps", n + 1, len(sources))
        self._wait()
        self._phase("demo edit")
        version = None
        if j.get("edit_id"):
            vid = self.client.upload(FIXTURES / "v1.mp4", "demo.mp4", "video/mp4")
            n = int(j.get("latest_version") or 0) + 1
            while True:
                try:
                    self.client.version(j["edit_id"], n, vid, 1.0, job_id=j["id"])
                    version = n
                    break
                except ProtocolError as e:
                    if e.code == "version_exists" and n < 200:
                        n += 1
                        continue
                    raise
        self._wait()
        self._phase("register")
        st = (j.get("style") or {}).get("id")
        if st and j.get("edit_id"):
            self.client.style_demo(st, int(j.get("style_version") or 1), j["edit_id"],
                                   {"sources": len(sources), "fetched": len(sources), "demo_version": version, "fake": True})


def handoff_phases() -> list[str]:
    return ["fetch job", "grade", "hand back"]


# ---------- the standalone fake (beats, polls, claims, finishes) ----------
class FakeWorker:
    def __init__(self, client: Client, scenario: str, *, caps: list[str] | None = None, beat_s: float = 15.0, poll_s: float | None = None,
                 tick: float = 0.05, once: bool = False, log: Callable[[str], None] = print):
        self.client, self.scenario, self.caps = client, scenario, caps
        self.beat_s, self.poll_s, self.tick, self.once, self.log = beat_s, poll_s, tick, once, log
        self.updated = False
        self.running: str | None = None
        self.cancel_ids: set[str] = set()
        self.quiet = threading.Event()  # offline_mid_job
        self.stop = threading.Event()

    def beat(self) -> None:
        sc = doctor.fake(self.scenario, self.caps, updated=self.updated)
        body = {"hostname": socket.gethostname(), "platform": _platform.system().lower(), "arch": _platform.machine(),
                "watcher_version": "fake", "bundle_version": sc["version"], "self_check": {"ok": sc["ok"], "failing": sc["failing"]},
                "caps": sc["caps"], "running_job_id": self.running,
                "resources": {"cpu_count": os.cpu_count() or 1, "memory_mb": 0, "disk_free_gb": 0}}
        try:
            self.client.heartbeat(body)
        except ProtocolError as e:
            self.log(f"[fake] heartbeat: HTTP {e.status} {e.code}")
            if e.status == 401:
                self.stop.set()

    def _beats(self) -> None:
        while not self.stop.is_set():
            if not self.quiet.is_set():
                self.beat()
            self.stop.wait(self.beat_s)

    def serve(self) -> int:
        threading.Thread(target=self._beats, daemon=True).start()
        while not self.stop.is_set():
            if self.quiet.is_set():
                self.stop.wait(1)
                continue
            wait = self.poll_s or 10
            try:
                p = self.client.poll()
                wait = self.poll_s or float(p.get("poll_every_s") or 10)
                if p.get("update") and not self.updated:
                    self.updated = True
                    self.log(f"[fake] updated to {p['update']}")
                    self.beat()
                self.cancel_ids = {str(c) for c in p.get("cancel") or []}
                if not p.get("paused") and p.get("jobs"):
                    if self.take(p["jobs"][0]["id"]) and self.once:
                        return 0
            except ProtocolError as e:
                self.log(f"[fake] poll: HTTP {e.status} {e.code} {e.message}")
                if e.status == 401:
                    return 1
            self.stop.wait(wait)
        return 0

    def take(self, job_id: str) -> bool:
        try:
            job = self.client.claim(job_id)
        except ProtocolError as e:
            self.log(f"[fake] claim refused: {e.message or e.code}")
            return False
        self.running = job["id"]
        self.beat()
        cancelled = threading.Event()

        def watch_cancel() -> None:
            while self.running == job["id"] and not cancelled.is_set():
                try:
                    p = self.client.poll()
                    if job["id"] in {str(c) for c in p.get("cancel") or []}:
                        cancelled.set()
                except ProtocolError:
                    pass
                time.sleep(max(self.tick * 4, 0.2))

        threading.Thread(target=watch_cancel, daemon=True).start()
        try:
            res = FakeJob(self.client, job, self.scenario, tick=self.tick, cancelled=cancelled.is_set, log=self.log).run()
        except Offline:
            self.log("[fake] going quiet mid-job (offline_mid_job)")
            self.quiet.set()
            self.running = None
            return False
        self.running = None
        self.client.finish(job["id"], res.status, res.reason)
        self.log(f"[fake] {job['kind']} {job['id']} {res.status}")
        self.beat()
        return True
