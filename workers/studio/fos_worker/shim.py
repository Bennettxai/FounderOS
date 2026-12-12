"""The loopback shim glassjaw talks to (spec/modules/M02-studio.md 6.17).

glassjaw at the pinned SHA calls the GladOS worker API under
/api/webhooks/glassjaw/ with camelCase bodies and small integer request ids.
This server answers those routes on 127.0.0.1 (random port, a per-session
token) and translates each one to the FounderOS worker protocol (5.4):

| glassjaw calls                         | the shim does                                         |
|----------------------------------------|-------------------------------------------------------|
| POST heartbeat (smoke)                 | answered here                                         |
| POST progress / GET progress?runId=    | POST /progress (mapped phases, 2 a second) / GET /runs|
| POST queue/join                        | POST /runs/join                                       |
| GET requests/:ref, PATCH requests/:ref | GET /jobs/:id; finish; picked_up reason = status line |
| POST requests {kind: grade}            | job.tgz up, then POST /jobs {kind: grade}             |
| GET requests/:grade (done)             | graded.tgz down into _handoff first                   |
| GET notes?status=new, PATCH notes/:id  | the claim's notes / PATCH /revisions/:id              |
| POST versions                          | preview + 50 MB part uploads + POST /versions         |
| POST stage, POST edits                 | PATCH /edits/:id                                      |
| POST shoots, POST import, requests?queue=1 | 410 not used under FounderOS                      |
"""

from __future__ import annotations

import json
import re
import secrets
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlsplit

from fos_worker import handoff
from fos_worker.library import Library
from fos_worker.progress import Reporter
from fos_worker.protocol import Client, ProtocolError

PREFIX = "/api/webhooks/glassjaw/"
GONE = "not used under FounderOS"

# glassjaw's pipeline.log step names (glassjaw/pipeline.py at the pinned SHA) to the 10 Studio phases.
STEP_TO_PHASE = {
    "fetch": "ingest", "ingest": "ingest", "transcribe": "transcribe", "takes": "plan cut", "cut": "plan cut",
    "qa": "cut QA", "preview": "cut QA", "grade": "grade plan", "conform": "conform", "graphics": "motion render",
    "final": "motion render", "master": "audio master", "upload": "upload",
}
GRADE_PHASES = ["fetch job", "grade", "hand back"]
# FounderOS job status to the GladOS request status glassjaw reads.
STATUS_OUT = {"queued": "new", "running": "picked_up", "done": "done", "failed": "failed", "cancelled": "cancelled"}


def phases_for(kind: str) -> list[str] | None:
    return GRADE_PHASES if kind == "grade" else None


class Shim:
    def __init__(self, client: Client, job: dict, lib: Library, reporter: Reporter, *, work: Path,
                 ffmpeg: str | None = None, ffprobe: str | None = None, log: Callable[[str], None] | None = None):
        self.client, self.job, self.lib, self.reporter, self.work = client, job, lib, reporter, Path(work)
        self.ffmpeg = ffmpeg or shutil.which("ffmpeg")
        self.ffprobe = ffprobe or shutil.which("ffprobe")
        self.log = log or (lambda _m: None)
        self.token = secrets.token_urlsafe(24)
        self.ref = int(job.get("ref") or 0)
        self.notes = {str(n["id"]): n for n in job.get("notes") or []}
        self.grades: dict[int, dict] = {}  # grade ref -> {id, job_name, pulled}
        self.versions: list[int] = []
        self.marked: dict[str, str] = {}
        self.finished: tuple[str, str | None] | None = None
        self.graded_pushed = False
        self.smoke_ready = False
        self.lock = threading.Lock()
        self.server: ThreadingHTTPServer | None = None
        self.thread: threading.Thread | None = None

    # ---------- lifecycle ----------
    def start(self) -> str:
        shim = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_a):  # never log request lines: they can carry the session token
                pass

            def _go(self, method: str) -> None:
                n = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(n) if n else b""
                if self.headers.get("authorization") != "Bearer " + shim.token:
                    return self._send(401, {"error": "unauthorized"})
                try:
                    body = json.loads(raw) if raw else {}
                except ValueError:
                    return self._send(400, {"error": "bad JSON"})
                u = urlsplit(self.path)
                if not u.path.startswith(PREFIX):
                    return self._send(404, {"error": "not found"})
                try:
                    status, out = shim.route(method, u.path[len(PREFIX):].strip("/"), parse_qs(u.query), body)
                except ProtocolError as e:
                    status, out = (e.status if 400 <= e.status < 600 else 502), {"error": e.message or e.code or "FounderOS refused it"}
                except (handoff.HandoffError, PermissionError, FileNotFoundError, ValueError) as e:
                    status, out = 400, {"error": str(e)}
                self._send(status, out)

            def _send(self, status: int, body: Any) -> None:
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):  # noqa: N802
                self._go("GET")

            def do_POST(self):  # noqa: N802
                self._go("POST")

            def do_PATCH(self):  # noqa: N802
                self._go("PATCH")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, name="fos-shim", daemon=True)
        self.thread.start()
        return self.url

    @property
    def url(self) -> str:
        assert self.server
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def stop(self) -> None:
        if self.server:
            self.server.shutdown()
            self.server.server_close()
            self.server = None
        self.reporter.flush()

    # ---------- routing ----------
    def route(self, method: str, path: str, query: dict, body: dict) -> tuple[int, Any]:
        parts = path.split("/") if path else []
        head = parts[0] if parts else ""
        if (method, head) in (("POST", "shoots"), ("POST", "import")) or (head == "requests" and len(parts) == 1 and method == "GET"):
            return 410, {"error": GONE}
        if (method, path) == ("POST", "heartbeat"):
            self.smoke_ready = self.smoke_ready or bool(body.get("ready"))
            return 200, {"ok": True}
        if path == "progress":
            return self.progress(body) if method == "POST" else self.run_answer(query)
        if (method, path) == ("POST", "queue/join"):
            self.client.join_run(str(body.get("label") or self.job.get("edit_name") or "run")[:120], str(body.get("kind") or self.job["kind"]),
                                 edit_id=self.job.get("edit_id"), fmt=body.get("format"))
            return 200, {"ok": True}
        if head == "requests":
            if len(parts) == 1 and method == "POST":
                return self.request_grade(body)
            if len(parts) == 2 and parts[1].isdigit():
                return self.get_request(int(parts[1])) if method == "GET" else self.patch_request(int(parts[1]), body)
        if head == "notes":
            if len(parts) == 1 and method == "GET":
                return 200, {"notes": [self._note_out(n) for n in self.notes.values()]}
            if len(parts) == 2 and method == "PATCH":
                return self.patch_note(parts[1], body)
        if (method, path) == ("POST", "versions"):
            return self.version(body)
        if (method, path) in (("POST", "stage"), ("POST", "edits")):
            return self.edit(path, body)
        return 404, {"error": "not found"}

    # ---------- progress ----------
    def _check_ref(self, rid: Any) -> None:
        if rid not in (None, "", self.ref, str(self.ref)):
            raise ValueError(f"request {rid} isn't the job running here")

    def progress(self, ev: dict) -> tuple[int, Any]:
        self._check_ref(ev.get("requestId"))
        step = str(ev.get("phase") or "").strip().lower()
        msg = ev.get("message")
        phases = self.reporter.phases
        mapped = "grade" if (self.job.get("kind") == "grade" and step == "grade") else STEP_TO_PHASE.get(step)
        has_num = bool(ev.get("unit")) and ev.get("done") is not None
        num = {"unit": str(ev["unit"]), "done": float(ev["done"]), "total": None if ev.get("total") is None else float(ev["total"])} if has_num else {}
        if mapped and mapped in phases:
            if self.reporter.step(mapped, msg or None, **num):
                has_num = False  # the numbers went with the step
        elif step and not ev.get("unit"):
            if self.reporter.phase is None:  # glassjaw's "starting" (or any step before a known one) opens the first phase
                self.reporter.step(phases[0], step if step != "starting" else "Starting")
            elif step != "starting":
                self.reporter.update("steps", 0, None, f"{step}: {msg}" if msg else step)
        if ev.get("ask"):
            self.reporter.ask(str(ev["ask"]))
        if has_num:
            if self.reporter.phase is None:
                self.reporter.step(phases[0])
            self.reporter.update(num["unit"], num["done"], num["total"], msg, self._segments(ev.get("segments")))
        if ev.get("outcome") in ("failed", "cancelled") and ev.get("error"):
            self.reporter.note(str(ev["error"])[:200])
        elif ev.get("outcome"):
            self.reporter.flush()
        return 200, {"ok": True, "runId": self.job.get("run_id")}

    def _segments(self, segs: Any) -> list[dict] | None:
        if not isinstance(segs, list) or not segs:
            return None
        out = []
        for s in segs[:400]:
            if not isinstance(s, dict):
                continue
            row: dict[str, Any] = {"frames": int(s.get("frames") or 0)}
            poster = s.get("poster") or s.get("posterPath")
            if poster:
                try:
                    p = self.lib.resolve(str(poster))
                    if p.is_file():
                        row["poster_upload_id"] = self.client.upload(p, p.name, "image/jpeg")
                except (PermissionError, ProtocolError, OSError):
                    pass
            out.append(row)
        return out

    def run_answer(self, query: dict) -> tuple[int, Any]:
        r = self.client.run(self.job["run_id"])
        return 200, {"question": r.get("question"), "answer": r.get("answer"), "answeredAt": r.get("answered_at"), "outcome": r.get("outcome")}

    # ---------- requests ----------
    def _request_out(self, ref: int, st: dict) -> dict:
        return {"id": ref, "kind": st.get("kind"), "status": STATUS_OUT.get(st.get("status"), st.get("status")),
                "reason": st.get("reason"), "editId": self.job.get("edit_id")}

    def get_request(self, ref: int) -> tuple[int, Any]:
        if ref == self.ref:
            return 200, self._request_out(ref, self.client.job_status(self.job["id"]))
        g = self.grades.get(ref)
        if not g:
            return 404, {"error": "not a request of this job"}
        st = self.client.job_status(g["id"])
        if st.get("status") == "done" and not g["pulled"]:
            handoff.pull_graded(self.client, self.lib, self.job["id"], g["job_name"], self.work)
            g["pulled"] = True
        return 200, self._request_out(ref, st)

    def patch_request(self, ref: int, body: dict) -> tuple[int, Any]:
        if ref != self.ref:
            return 404, {"error": "not a request of this job"}
        status = body.get("status")
        if status == "picked_up":
            self.client.set_status_line(self.job["id"], body.get("reason"))
            return 200, self._request_out(ref, {"kind": self.job["kind"], "status": "running"})
        if status not in ("done", "failed", "cancelled"):
            return 400, {"error": "status is picked_up, done, failed or cancelled"}
        reason = body.get("reason") or (None if status != "failed" else "the edit session marked it failed")
        if status == "done" and self.job.get("kind") == "grade":
            self.push_graded()
        self.client.finish(self.job["id"], status, reason)
        with self.lock:
            self.finished = (status, reason)
        return 200, self._request_out(ref, {"kind": self.job["kind"], "status": status, "reason": reason})

    def push_graded(self) -> None:
        with self.lock:
            if self.graded_pushed:
                return
            name = handoff.job_name_from_ask(self.job.get("ask"), str(self.job.get("parent_id") or self.job["id"]))
            handoff.push_graded(self.client, self.lib, self.job.get("handoff") or {}, name, self.work)
            self.graded_pushed = True

    def request_grade(self, body: dict) -> tuple[int, Any]:
        if body.get("kind") != "grade":
            return 410, {"error": GONE}
        self._check_ref(body.get("parentId"))
        name = handoff.job_name_from_ask(body.get("ask"), str(self.job["id"]))
        g = handoff.request_grade(self.client, self.lib, self.job["id"], name, self.work)
        ref = int(g.get("ref") or (max([self.ref, *self.grades]) + 1))
        self.grades[ref] = {"id": g["id"], "job_name": name, "pulled": False}
        self.reporter.note("Waiting for a Mac to grade")
        return 201, {"id": ref, "kind": "grade", "status": STATUS_OUT.get(g.get("status"), "new")}

    # ---------- notes ----------
    def _note_out(self, n: dict) -> dict:
        return {"id": str(n["id"]), "editId": self.job.get("edit_id"), "requestId": self.ref, "atMs": n.get("at_ms"),
                "body": n.get("body"), "status": self.marked.get(str(n["id"]), "new")}

    def patch_note(self, note_id: str, body: dict) -> tuple[int, Any]:
        if note_id not in self.notes:
            return 404, {"error": "not a note this job carries"}
        status = body.get("status")
        if status not in ("fixing", "fixed", "cant_do"):
            return 400, {"error": "status is fixing, fixed or cant_do"}
        self.client.revision(note_id, status, body.get("reason"))
        with self.lock:
            self.marked[note_id] = status
        return 200, self._note_out(self.notes[note_id])

    # ---------- versions and edits ----------
    def version(self, body: dict) -> tuple[int, Any]:
        if not self.job.get("edit_id"):
            return 400, {"error": "this job has no edit to add a version to"}
        video = self.lib.resolve(str(body.get("videoPath") or ""))
        if not video.is_file():
            return 400, {"error": f"{body.get('videoPath')} isn't in the library"}
        poster = self.lib.resolve(str(body["posterPath"])) if body.get("posterPath") else None
        if poster is None or not poster.is_file():
            poster = self._frame(video)
        duration = float(body.get("durationS") or 0) or self._duration(video)
        if duration <= 0:
            return 400, {"error": "durationS is needed (ffprobe couldn't read it)"}
        preview = self._preview(video)
        self._phase_or_note("upload", "Uploading the new version")
        size = video.stat().st_size
        self.reporter.update("bytes", 0, size)
        vid = self.client.upload(video, video.name, "video/mp4")
        self.reporter.update("bytes", size, size)
        self.reporter.flush(wait=True)
        pid = self.client.upload(poster, poster.name, "image/jpeg") if poster else None
        prv = self.client.upload(preview, preview.name, "video/mp4") if preview else None
        self._phase_or_note("register", "Registering the version")
        number = _int(body.get("number"))
        v = self._register(number, vid, duration, pid, prv)
        with self.lock:
            self.versions.append(int(v.get("number") or 0))
        return 201, {"ok": True, "number": v.get("number")}

    def _phase_or_note(self, phase: str, message: str) -> None:
        """A step when the job's phases have it (an edit); a note in the current phase otherwise (training's demo)."""
        if phase in self.reporter.phases:
            self.reporter.step(phase, message)
        else:
            self.reporter.update("steps", 0, None, message)

    def _register(self, number: int | None, vid: str, duration: float, pid: str | None, prv: str | None) -> dict:
        # Without a number from glassjaw: the claim's latest_version + 1 (and on past a 409, should one land meanwhile).
        n = number or int(self.job.get("latest_version") or 0) + 1
        for _ in range(200):
            try:
                return self.client.version(self.job["edit_id"], n, vid, duration, poster_upload_id=pid, preview_upload_id=prv, job_id=self.job["id"])
            except ProtocolError as e:
                if e.code == "version_exists" and number is None:
                    n += 1
                    continue
                raise
        raise ValueError("no free version number")

    def edit(self, path: str, body: dict) -> tuple[int, Any]:
        eid = self.job.get("edit_id")
        if not eid:
            return 200, {"ok": True}
        if path == "stage":
            stage = "in_edit" if str(body.get("stage") or "") in ("in_edit", "editing", "edit") else None
            prog = body.get("progress")
            self.client.edit_patch(eid, stage=stage, progress=None if prog is None else max(0.0, min(1.0, float(prog))))
        else:
            name = str(body.get("name") or body.get("title") or "").strip()
            if name:
                try:
                    self.client.edit_patch(eid, name=name[:120])
                except ProtocolError as e:
                    if e.code != "name_locked":
                        raise
        return 200, {"ok": True, "id": eid}

    # ---------- media helpers ----------
    def _frame(self, video: Path) -> Path | None:
        if not self.ffmpeg:
            return None
        out = self.work / (video.stem + ".poster.jpg")
        r = subprocess.run([self.ffmpeg, "-loglevel", "error", "-y", "-i", str(video), "-frames:v", "1", "-q:v", "4", str(out)],
                           capture_output=True)
        return out if r.returncode == 0 and out.exists() else None

    def _preview(self, video: Path) -> Path | None:
        """The muted 360 px hover preview."""
        if not self.ffmpeg:
            return None
        out = self.work / (video.stem + ".preview.mp4")
        r = subprocess.run([self.ffmpeg, "-loglevel", "error", "-y", "-i", str(video), "-an", "-vf", "scale=-2:360", "-c:v", "libx264",
                            "-preset", "veryfast", "-crf", "30", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out)], capture_output=True)
        return out if r.returncode == 0 and out.exists() else None

    def _duration(self, video: Path) -> float:
        if not self.ffprobe:
            return 0.0
        r = subprocess.run([self.ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(video)],
                           capture_output=True, text=True)
        try:
            return float(r.stdout.strip())
        except ValueError:
            return 0.0


def _int(v: Any) -> int | None:
    if isinstance(v, int):
        return v if v > 0 else None
    if isinstance(v, str) and re.fullmatch(r"\d+", v.strip()):
        return int(v) or None
    return None
