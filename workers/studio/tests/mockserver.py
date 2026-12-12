"""A recorded-contract mock of FounderOS's worker routes (spec/modules/M02-studio.md 5.4).

Shapes follow the Go types the contract is generated from
(internal/founderos/studio/types.go: PollReply, ClaimPayload, ProgressInput,
UploadOpened, VersionCreate, GradeRequest, InputsReply, ...). Go's own rules
that the worker depends on are kept: bearer machine tokens, one job per
worker, progress at most 2 a second per run with step changes passing (429
`progress_throttled`), 409 `run_finished`, parts of exactly chunk_bytes
except the last, idempotent finish, `version_exists`, the grade hold.

One behaviour differs on purpose: the graded.tgz upload Go opens for a grade
job takes any size here (see the protocol gap in the build report).
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

CHUNK = 50 * 1024 * 1024
W = "/api/v1/fos-worker"
S = W + "/studio"


def err(status, code, message=""):
    return status, {"error": {"code": code, "message": message}}


class Mock:
    def __init__(self, chunk: int = CHUNK):
        self.chunk = chunk
        self.lock = threading.RLock()
        self.workers: dict[str, dict] = {}  # token -> worker
        self.jobs: dict[str, dict] = {}
        self.runs: dict[str, dict] = {}
        self.uploads: dict[str, dict] = {}
        self.media: dict[str, bytes] = {}
        self.versions: list[dict] = []
        self.revisions: list[dict] = []
        self.edit_patches: list[dict] = []
        self.skills: list[dict] = []
        self.index: list[dict] = []
        self.style_sources: list[dict] = []
        self.source_refusals: list[str] = []
        self.demos: list[dict] = []
        self.styles: dict[str, str] = {}  # style id -> status
        self.beats: list[dict] = []
        self.status_lines: list[tuple[str, str | None]] = []
        self.finishes: list[tuple[str, dict]] = []
        self.joins: list[dict] = []
        self.calls: list[tuple[str, str, dict | None, str | None]] = []  # method, path, body, auth
        self.fail_next: dict[str, list[int]] = {}  # "METHOD /path-prefix" -> statuses to answer first
        self.last_progress: dict[str, float] = {}
        self.throttled = 0
        self.bundle_bytes: bytes | None = None
        self.update: str | None = None
        self.paused = False
        self.next_ref = 100
        self.srv: ThreadingHTTPServer | None = None

    # ---------- setup helpers ----------
    def worker(self, name: str, caps=("edit", "render", "train")) -> str:
        ws = uuid.UUID(int=0x1234).hex
        token = f"fosw_{ws}_{uuid.uuid4().hex}{uuid.uuid4().hex[:8]}"
        self.workers[token] = {"id": str(uuid.uuid4()), "name": name, "caps": list(caps), "running": None}
        return token

    def add_job(self, kind="start_edit", *, edit_id=None, notes=None, inputs=None, worker_token=None, **extra) -> dict:
        with self.lock:
            jid = str(uuid.uuid4())
            self.next_ref += 1
            j = {"id": jid, "ref": self.next_ref, "kind": kind, "status": "queued", "hold": None, "reason": None,
                 "edit_id": edit_id if edit_id is not None else (str(uuid.uuid4()) if kind != "grade" else None),
                 "edit_name": "Austin reel", "format": "short-form", "graded": False, "skip_grade": False, "owner": "owner",
                 "ask": extra.pop("ask", "Cut a 45 s reel"), "notes": notes or [], "shots": extra.pop("shots", []), "style": None,
                 "skills": [], "brief": extra.pop("brief", "Must: no em dashes."), "idea": None, "parent_id": extra.pop("parent_id", None),
                 "run_id": None, "inputs": inputs or [], "handoff": None, "assets": [], "taken_by": None,
                 "for_worker": self.workers[worker_token]["id"] if worker_token else None, "cancel": False, **extra}
            self.jobs[jid] = j
            return j

    def put_media(self, data: bytes, name: str = "f") -> str:
        key = f"k/{uuid.uuid4().hex}/{name}"
        self.media[key] = data
        return key

    def sign(self, key: str) -> str:
        tok = hashlib.sha256(key.encode()).hexdigest()[:24]
        self.media["tok:" + tok] = self.media[key]
        return f"/api/v1/fos/media/{tok}"

    # ---------- server ----------
    def start(self) -> str:
        mock = self

        class H(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_a):
                pass

            def handle_one(self, method):
                n = int(self.headers.get("content-length") or 0)
                raw = self.rfile.read(n) if n else b""
                u = urlsplit(self.path)
                auth = self.headers.get("authorization")
                status, body, headers = mock.dispatch(method, u.path, parse_qs(u.query), raw, auth, self.headers.get("content-type", ""))
                data = body if isinstance(body, bytes) else json.dumps(body).encode()
                self.send_response(status)
                for k, v in (headers or {}).items():
                    self.send_header(k, v)
                self.send_header("content-type", "application/octet-stream" if isinstance(body, bytes) else "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                self.handle_one("GET")

            def do_POST(self):
                self.handle_one("POST")

            def do_PUT(self):
                self.handle_one("PUT")

            def do_PATCH(self):
                self.handle_one("PATCH")

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.srv.daemon_threads = True
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{self.srv.server_address[1]}"

    def stop(self):
        if self.srv:
            self.srv.shutdown()
            self.srv.server_close()

    # ---------- routing ----------
    def dispatch(self, method, path, query, raw, auth, ctype):
        body = None
        if raw and "json" in ctype:
            body = json.loads(raw)
        with self.lock:
            self.calls.append((method, path, body, auth))
            for key, statuses in list(self.fail_next.items()):
                m, _, prefix = key.partition(" ")
                if m == method and path.startswith(prefix) and statuses:
                    return statuses.pop(0), {"error": {"code": "injected", "message": "injected"}}, None
        if path.startswith("/api/v1/fos/media/"):
            if auth:
                return 400, {"error": {"code": "token_on_media", "message": "a machine token was sent to a media link"}}, None
            data = self.media.get("tok:" + path.rsplit("/", 1)[1])
            return (200, data, None) if data is not None else (404, {"error": {"code": "not_found"}}, None)
        w = self.workers.get((auth or "")[7:]) if (auth or "").startswith("Bearer ") else None
        if w is None:
            return 401, {"error": {"code": "token_invalid", "message": "no"}}, None
        with self.lock:
            st, out = self.route(w, method, path, query, body, raw)
        hdrs = None
        if isinstance(out, dict) and "__location" in out:
            hdrs = {"location": out.pop("__location")}
        return st, out, hdrs

    def route(self, w, method, path, q, b, raw):
        if (method, path) == ("POST", W + "/heartbeat"):
            self.beats.append({**b, "_worker": w["name"]})
            w["caps"] = b.get("caps") or w["caps"]
            return 200, {"computer_id": w["id"], "status": "running", "next_beat_ms": 15000}
        if not path.startswith(S + "/"):
            return err(404, "not_found")
        p = path[len(S) + 1:]
        m = re.fullmatch(r"jobs/([0-9a-f-]{36})(/claim|/finish|/inputs)?", p)
        if p == "jobs" and method == "GET":
            return 200, self.poll(w, q)
        if p == "jobs" and method == "POST":
            return self.grade(w, b)
        if m:
            j = self.jobs.get(m.group(1))
            if not j:
                return err(404, "not_found")
            sub = m.group(2)
            if sub == "/claim":
                return self.claim(w, j)
            if sub == "/finish":
                return self.finish(w, j, b)
            if sub == "/inputs":
                return self.inputs(w, j)
            if method == "PATCH":
                if j["taken_by"] != w["id"]:
                    return err(409, "job_not_yours")
                self.status_lines.append((j["id"], b.get("status_line")))
                return 200, self.job_view(j)
            return 200, {k: j[k] for k in ("id", "kind", "status", "hold", "reason")}
        if p == "progress":
            return self.progress(w, b)
        m = re.fullmatch(r"runs/([0-9a-f-]{36})", p)
        if m:
            r = self.runs.get(m.group(1))
            return (200, {k: r.get(k) for k in ("question", "answer", "answered_at", "outcome")}) if r else err(404, "not_found")
        if p == "runs/join":
            self.joins.append(b)
            rid = str(uuid.uuid4())
            self.runs[rid] = {"id": rid, "origin": "terminal", "worker": w["id"], "steps": [], "events": []}
            return 200, {"id": rid, "origin": "terminal", "label": b.get("label"), "kind": b.get("kind")}
        m = re.fullmatch(r"revisions/([0-9a-f-]{36})", p)
        if m:
            note = next((n for j in self.jobs.values() if j["taken_by"] == w["id"] for n in j["notes"] if n["id"] == m.group(1)), None)
            if not note:
                return err(404, "not_found")
            if b.get("status") == "cant_do" and not (b.get("reason") or "").strip():
                return err(400, "cant_do_reason")
            self.revisions.append({"id": m.group(1), **b})
            return 200, {"id": m.group(1), "status": b["status"]}
        m = re.fullmatch(r"edits/([0-9a-f-]{36})", p)
        if m:
            self.edit_patches.append({"id": m.group(1), **b})
            return 200, {"id": m.group(1)}
        if p == "uploads" and method == "POST":
            return self.open_upload(w, b)
        m = re.fullmatch(r"uploads/([0-9a-f-]{36})/parts/(\d+)", p)
        if m and method == "PUT":
            return self.part(w, m.group(1), int(m.group(2)), raw)
        m = re.fullmatch(r"uploads/([0-9a-f-]{36})/complete", p)
        if m:
            return self.complete(w, m.group(1), b or {})
        if p == "versions":
            return self.version(w, b)
        m = re.fullmatch(r"footage/([0-9a-f-]{36})/index", p)
        if m:
            for s in b.get("shots") or []:
                if s["t_out_ms"] - s["t_in_ms"] > 20000:
                    return err(400, "shot_too_long")
            self.index.append({"clip_id": m.group(1), **b})
            return 200, {"clip": {"id": m.group(1)}, "shots": b.get("shots", [])}
        m = re.fullmatch(r"style-sources/([0-9a-f-]{36})", p)
        if m and method == "PATCH":
            if b.get("state") not in ("waiting", "uploading", "fetching", "fetched", "failed"):
                return err(400, "invalid_state")
            self.style_sources.append({"id": m.group(1), **b})
            if (b.get("duration_s") or 0) > 900:
                self.source_refusals.append(m.group(1))
                return err(409, "source_too_long", "A source is at most 15 minutes.")
            if b.get("upload_id") and self.uploads.get(b["upload_id"], {}).get("state") != "complete":
                return err(409, "upload_incomplete")
            return 200, {"id": m.group(1), "state": b["state"]}
        m = re.fullmatch(r"styles/([0-9a-f-]{36})/demo", p)
        if m:
            if self.styles.get(m.group(1), "training") != "training":
                return err(409, "style_not_training")
            self.styles[m.group(1)] = "review"
            self.demos.append({"style_id": m.group(1), **b})
            return 200, {"id": m.group(1), "status": "review"}
        if p == "skills":
            self.skills = b["skills"]
            return 200, {"added": len(b["skills"]), "changed": 0, "removed": 0}
        if p == "bundle":
            if self.bundle_bytes is None:
                return err(503, "not_configured", "The release bundle isn't built yet.")
            key = self.put_media(self.bundle_bytes, "bundle.tgz")
            return 302, {"__location": self.sign(key)}
        return err(404, "not_found")

    # ---------- handlers ----------
    def job_view(self, j):
        return {k: j.get(k) for k in ("id", "ref", "kind", "status", "hold", "edit_id", "edit_name", "reason")}

    def poll(self, w, q):
        if "status" in q:
            mine = [self.job_view(j) for j in self.jobs.values() if j["taken_by"] == w["id"] and j["status"] == q["status"][0]]
            return {"jobs": mine, "paused": False, "cancel": [], "poll_every_s": 10}
        offer = [] if self.paused else [
            {**self.job_view(j), "position": j["ref"]} for j in sorted(self.jobs.values(), key=lambda x: x["ref"])
            if j["status"] == "queued" and j["for_worker"] in (None, w["id"]) and (j["kind"] != "grade" or "grade" in w["caps"])]
        cancel = [j["id"] for j in self.jobs.values() if j["cancel"] and j["taken_by"] == w["id"] and j["status"] == "running"]
        out = {"jobs": offer, "paused": self.paused, "cancel": cancel, "poll_every_s": 10}
        if self.update:
            out["update"] = self.update
        return out

    def claim(self, w, j):
        if j["status"] != "queued":
            return err(409, "claim_refused", f"{j['edit_name']} is {j['status']}")
        if j["kind"] == "grade" and "grade" not in w["caps"]:
            return err(409, "claim_refused", f"{w['name']} cannot grade")
        if w["running"]:
            return err(409, "claim_refused", f"another video is still running on {w['name']}; one job at a time")
        rid = str(uuid.uuid4())
        j.update(status="running", taken_by=w["id"], run_id=rid)
        w["running"] = j["id"]
        self.runs[rid] = {"id": rid, "job": j["id"], "steps": [], "events": [], "question": None, "answer": None, "outcome": None}
        if j["kind"] == "grade":
            j["handoff"] = self.grade_handoff(w, j)
        payload = {k: j[k] for k in ("id", "ref", "kind", "edit_id", "edit_name", "format", "graded", "skip_grade", "owner", "ask",
                                     "notes", "shots", "style", "skills", "brief", "idea", "parent_id", "run_id", "inputs", "handoff", "assets")}
        # Training fields the worker needs that Go's ClaimJob doesn't carry yet (proposed: sources, style_version).
        edit_versions = [v["number"] for v in self.versions if v["edit_id"] == j["edit_id"]] if j["edit_id"] else []
        payload["latest_version"] = max(edit_versions) if edit_versions else None
        for k in ("sources", "style_version"):
            if k in j:
                payload[k] = j[k]
        return 200, {"job": payload}

    def grade_handoff(self, w, j):
        parent = self.jobs[j["parent_id"]]
        up = self.uploads.get(j.get("job_upload_id") or "")
        gid = str(uuid.uuid4())
        self.uploads[gid] = {"id": gid, "owner": w["id"], "chunk": self.chunk, "parts_total": None, "size": None, "parts": {},
                             "state": "open", "name": "graded.tgz"}
        j["graded_upload_id"] = gid
        return {"job_url": self.sign(up["key"]) if up and up["state"] == "complete" else None, "graded_put_upload_id": gid,
                "parent_job_id": parent["id"], "job_upload_id": j.get("job_upload_id")}

    def finish(self, w, j, b):
        st = b.get("status")
        if st not in ("done", "failed", "cancelled"):
            return err(400, "invalid_status")
        if st == "failed" and not (b.get("reason") or "").strip():
            return err(400, "reason_required")
        if j["status"] in ("done", "failed", "cancelled"):
            return (200, self.job_view(j)) if j["status"] == st else err(409, "job_closed", f"already {j['status']}")
        if j["taken_by"] != w["id"]:
            return err(409, "job_not_yours")
        j.update(status=st, reason=b.get("reason"))
        self.finishes.append((j["id"], b))
        w["running"] = None
        r = self.runs.get(j["run_id"])
        if r:
            r["outcome"] = st
        if j["kind"] == "grade":
            parent = self.jobs[j["parent_id"]]
            parent["hold"] = None
        return 200, self.job_view(j)

    def inputs(self, w, j):
        if j["taken_by"] != w["id"]:
            return err(409, "job_not_yours")
        out = {"inputs": j["inputs"]}
        if j["kind"] == "grade":
            out["handoff"] = j["handoff"]
            return 200, out
        g = next((x for x in self.jobs.values() if x.get("parent_id") == j["id"] and x["kind"] == "grade"), None)
        if g:
            h = {"parent_job_id": j["id"]}
            up = self.uploads.get(g.get("graded_upload_id") or "")
            if g["status"] == "done" and up and up["state"] == "complete":
                h["graded_url"] = self.sign(up["key"])
            out["handoff"] = h
        return 200, out

    def grade(self, w, b):
        if b.get("kind") != "grade":
            return err(400, "invalid_kind")
        parent = self.jobs.get(b.get("parent_id") or "")
        if not parent or parent["taken_by"] != w["id"] or parent["status"] != "running":
            return err(409, "parent_not_running_here")
        parent["hold"] = "grade"
        g = self.add_job("grade", edit_id=parent["edit_id"], parent_id=parent["id"], ask=b.get("ask"), job_upload_id=b.get("job_upload_id"),
                         inputs=parent["inputs"])
        return 201, self.job_view(g)

    def progress(self, w, b):
        rid = b.get("run_id")
        if not rid and b.get("job_id"):
            rid = (self.jobs.get(b["job_id"]) or {}).get("run_id")
        r = self.runs.get(rid or "")
        if not r:
            return err(400, "run_required")
        if r.get("outcome"):
            return err(409, "run_finished")
        if not b.get("phase") or not (1 <= b.get("phase_index", 1) <= b.get("phase_count", 1) <= 100):
            return err(400, "invalid_phase_index")
        if len(b.get("message") or "") > 200:
            return err(400, "too_long")
        last = r["steps"][-1] if r["steps"] else None
        changed = last is None or last != (b["phase"], b["phase_index"])
        now = time.monotonic()
        if not changed and now - self.last_progress.get(rid, -9) < 0.5:
            self.throttled += 1
            return err(429, "progress_throttled")
        self.last_progress[rid] = now
        if changed:
            r["steps"].append((b["phase"], b["phase_index"]))
        if b.get("ask"):
            r["question"] = b["ask"]
        r["events"].append(b)
        return 200, {"run_id": rid, "accepted": True}

    def open_upload(self, w, b):
        uid = str(uuid.uuid4())
        size = int(b["size_bytes"])
        parts = max(1, -(-size // self.chunk))
        self.uploads[uid] = {"id": uid, "owner": w["id"], "chunk": self.chunk, "parts_total": parts, "size": size, "parts": {},
                             "state": "open", "name": b["name"], "purpose": b.get("purpose")}
        return 201, {"id": uid, "chunk_bytes": self.chunk, "parts_total": parts}

    def part(self, w, uid, n, raw):
        u = self.uploads.get(uid)
        if not u or u["owner"] != w["id"]:
            return err(404, "not_found")
        if u["parts_total"] is not None:
            if not 1 <= n <= u["parts_total"]:
                return err(400, "upload_part_size")
            want = u["chunk"] if n < u["parts_total"] else u["size"] - (u["parts_total"] - 1) * u["chunk"]
            if len(raw) != want:
                return err(400, "upload_part_size", f"Part {n} must be {want} bytes; it was {len(raw)}.")
        u["parts"][n] = raw
        return 200, {"n": n, "etag": hashlib.sha256(raw).hexdigest()[:32]}

    def complete(self, w, uid, b):
        u = self.uploads.get(uid)
        if not u or u["owner"] != w["id"]:
            return err(404, "not_found")
        total = u["parts_total"] or len(u["parts"])
        if len(u["parts"]) != total:
            return err(409, "upload_incomplete")
        data = b"".join(u["parts"][i] for i in range(1, total + 1))
        if b.get("sha256") and hashlib.sha256(data).hexdigest() != b["sha256"]:
            return err(409, "sha256_mismatch")
        u["key"] = self.put_media(data, u["name"])
        u["state"] = "complete"
        u["part_sizes"] = [len(u["parts"][i]) for i in range(1, total + 1)]
        return 200, {"upload": {"id": uid, "state": "complete", "size_bytes": len(data)}}

    def version(self, w, b):
        for k in ("edit_id", "number", "video_upload_id", "duration_s"):
            if k not in b:
                return err(400, "invalid_version")
        if any(v["edit_id"] == b["edit_id"] and v["number"] == b["number"] for v in self.versions):
            return err(409, "version_exists", f"already has v{b['number']}")
        for k in ("video_upload_id", "poster_upload_id", "preview_upload_id"):
            if b.get(k) and self.uploads.get(b[k], {}).get("state") != "complete":
                return err(409, "upload_incomplete")
        self.versions.append(b)
        return 201, {"edit_id": b["edit_id"], "number": b["number"]}
