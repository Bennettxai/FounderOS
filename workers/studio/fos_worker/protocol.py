"""The worker protocol client (spec/modules/M02-studio.md 5.4).

Every call carries the machine token as a bearer token, times out after
30 s, and retries 429 and 5xx answers (and network errors) with exponential
backoff. Progress is the exception: a 429 there means the event was dropped
on purpose (2 a second per run), so it is never retried.

The token is never logged, printed or put in an exception message.
"""

from __future__ import annotations

import hashlib
import json
import os
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

STUDIO = "/api/v1/fos-worker/studio"
HEARTBEAT = "/api/v1/fos-worker/heartbeat"
CHUNK_BYTES = 50 * 1024 * 1024  # 50 MB parts (SPEC 6.14)


class ProtocolError(Exception):
    """A non-2xx answer. `code` is the server's error code when it sent one."""

    def __init__(self, status: int, code: str, message: str, path: str, body: Any = None):
        self.status, self.code, self.message, self.path, self.body = status, code, message, path, body
        super().__init__(f"{path}: HTTP {status} {code}: {message}".strip())


class NetworkError(ProtocolError):
    def __init__(self, path: str, reason: str):
        super().__init__(0, "network", reason, path)


@dataclass
class Response:
    status: int
    body: Any
    headers: dict[str, str]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # we follow redirects ourselves, without the token
        return None


class Client:
    def __init__(self, api_url: str, token: str, *, timeout: float = 30.0, retries: int = 4, backoff: float = 0.5,
                 sleep: Callable[[float], None] = time.sleep, log: Callable[[str], None] | None = None):
        self.api_url = api_url.rstrip("/")
        self._token = token
        self.timeout, self.retries, self.backoff = timeout, retries, backoff
        self.sleep = sleep
        self.log = log or (lambda _m: None)
        self._opener = urllib.request.build_opener(_NoRedirect)

    def __repr__(self) -> str:
        return f"Client({self.api_url!r})"

    # ---------- transport ----------
    def _url(self, path: str) -> str:
        return path if path.startswith(("http://", "https://")) else self.api_url + path

    def request(self, method: str, path: str, body: Any = None, *, data: bytes | None = None,
                content_type: str | None = None, retry: bool = True, retry_429: bool = True, auth: bool = True) -> Response:
        url = self._url(path)
        headers = {"accept": "application/json"}
        if auth:
            headers["authorization"] = "Bearer " + self._token
        payload = data
        if body is not None:
            payload = json.dumps(body).encode()
            headers["content-type"] = "application/json"
        elif data is not None:
            headers["content-type"] = content_type or "application/octet-stream"
        attempt = 0
        while True:
            req = urllib.request.Request(url, data=payload, method=method, headers=headers)
            status, raw, hdrs, err = 0, b"", {}, ""
            try:
                with self._opener.open(req, timeout=self.timeout) as res:
                    status, raw, hdrs = res.status, res.read(), {k.lower(): v for k, v in res.headers.items()}
            except urllib.error.HTTPError as e:
                status, raw, hdrs = e.code, e.read() or b"", {k.lower(): v for k, v in (e.headers or {}).items()}
            except (urllib.error.URLError, socket.timeout, TimeoutError, ConnectionError, OSError) as e:
                err = str(getattr(e, "reason", e))
            retryable = (not err and (status >= 500 or (status == 429 and retry_429))) or bool(err)
            if retry and retryable and attempt < self.retries:
                wait = self.backoff * (2 ** attempt)
                ra = hdrs.get("retry-after")
                if ra and ra.isdigit():
                    wait = max(wait, min(float(ra), 60.0))
                self.log(f"{method} {path}: {'network error' if err else f'HTTP {status}'}; retry in {wait:.1f}s")
                self.sleep(wait)
                attempt += 1
                continue
            if err:
                raise NetworkError(path, err)
            parsed: Any = raw
            if raw and "json" in hdrs.get("content-type", "json"):
                try:
                    parsed = json.loads(raw)
                except ValueError:
                    parsed = raw
            elif not raw:
                parsed = {}
            if 300 <= status < 400:
                return Response(status, parsed, hdrs)
            if status >= 400:
                code, msg = "", ""
                if isinstance(parsed, dict):
                    e = parsed.get("error")
                    if isinstance(e, dict):
                        code, msg = str(e.get("code") or ""), str(e.get("message") or "")
                    elif isinstance(e, str):
                        msg = e
                raise ProtocolError(status, code, msg, path, parsed)
            return Response(status, parsed, hdrs)

    def _json(self, method: str, path: str, body: Any = None, **kw) -> Any:
        return self.request(method, path, body, **kw).body

    # ---------- M06 ----------
    def heartbeat(self, beat: dict) -> dict:
        return self._json("POST", HEARTBEAT, beat, retry=False)

    # ---------- jobs ----------
    def poll(self) -> dict:
        return self._json("GET", f"{STUDIO}/jobs?queue=1")

    def own_jobs(self, status: str) -> dict:
        return self._json("GET", f"{STUDIO}/jobs?status={urllib.parse.quote(status)}")

    def claim(self, job_id: str) -> dict:
        return self._json("POST", f"{STUDIO}/jobs/{job_id}/claim", retry_429=False)["job"]

    def set_status_line(self, job_id: str, line: str | None) -> dict:
        return self._json("PATCH", f"{STUDIO}/jobs/{job_id}", {"status_line": None if line is None else line[:200]})

    def finish(self, job_id: str, status: str, reason: str | None = None, claude_session_s: float | None = None) -> dict:
        body: dict[str, Any] = {"status": status}
        if reason:
            body["reason"] = reason[:300]
        if claude_session_s is not None:
            body["usage"] = {"claude_session_s": round(float(claude_session_s), 1)}
        return self._json("POST", f"{STUDIO}/jobs/{job_id}/finish", body)

    def job_status(self, job_id: str) -> dict:
        return self._json("GET", f"{STUDIO}/jobs/{job_id}")

    def request_grade(self, parent_id: str, ask: str | None = None, job_upload_id: str | None = None) -> dict:
        body: dict[str, Any] = {"kind": "grade", "parent_id": parent_id}
        if ask:
            body["ask"] = ask
        if job_upload_id:
            body["job_upload_id"] = job_upload_id
        return self._json("POST", f"{STUDIO}/jobs", body)

    def inputs(self, job_id: str) -> dict:
        return self._json("GET", f"{STUDIO}/jobs/{job_id}/inputs")

    # ---------- runs ----------
    def progress(self, event: dict) -> bool:
        """True when Go took the event; False when it dropped it (429, over 2 a second)."""
        try:
            r = self._json("POST", f"{STUDIO}/progress", event, retry_429=False)
        except ProtocolError as e:
            if e.status == 429:
                return False
            raise
        return bool(r.get("accepted", True)) if isinstance(r, dict) else True

    def run(self, run_id: str) -> dict:
        return self._json("GET", f"{STUDIO}/runs/{run_id}")

    def join_run(self, label: str, kind: str, edit_id: str | None = None, run_id: str | None = None, fmt: str | None = None) -> dict:
        body = {k: v for k, v in {"label": label, "kind": kind, "edit_id": edit_id, "run_id": run_id, "format": fmt}.items() if v}
        return self._json("POST", f"{STUDIO}/runs/join", body)

    # ---------- notes, edits ----------
    def revision(self, note_id: str, status: str, reason: str | None = None) -> dict:
        body = {"status": status}
        if reason:
            body["reason"] = reason[:200]
        return self._json("PATCH", f"{STUDIO}/revisions/{note_id}", body)

    def edit_patch(self, edit_id: str, *, name: str | None = None, stage: str | None = None, progress: float | None = None) -> dict:
        body = {k: v for k, v in {"name": name, "stage": stage, "progress": progress}.items() if v is not None}
        return self._json("PATCH", f"{STUDIO}/edits/{edit_id}", body)

    # ---------- uploads ----------
    def upload(self, source: Path | bytes, name: str, content_type: str = "application/octet-stream") -> str:
        """Open a worker_output upload, send it in the server's parts (50 MB), complete it; return its id."""
        size = len(source) if isinstance(source, (bytes, bytearray)) else Path(source).stat().st_size
        opened = self._json("POST", f"{STUDIO}/uploads", {"purpose": "worker_output", "name": name[:255], "size_bytes": size,
                                                         "content_type": content_type})
        self.upload_parts(opened["id"], source, int(opened.get("chunk_bytes") or CHUNK_BYTES),
                          int(opened.get("parts_total") or max(1, -(-size // CHUNK_BYTES))))
        return opened["id"]

    def upload_parts(self, upload_id: str, source: Path | bytes, chunk: int = CHUNK_BYTES, parts: int | None = None) -> dict:
        size = len(source) if isinstance(source, (bytes, bytearray)) else Path(source).stat().st_size
        total = parts or max(1, -(-size // chunk))
        h = hashlib.sha256()
        fh = None if isinstance(source, (bytes, bytearray)) else open(source, "rb")
        try:
            for n in range(1, total + 1):
                if fh is None:
                    piece = bytes(source[(n - 1) * chunk: n * chunk])
                else:
                    piece = fh.read(chunk)
                h.update(piece)
                self.request("PUT", f"{STUDIO}/uploads/{upload_id}/parts/{n}", data=piece)
        finally:
            if fh:
                fh.close()
        return self._json("POST", f"{STUDIO}/uploads/{upload_id}/complete", {"sha256": h.hexdigest()})

    def version(self, edit_id: str, number: int, video_upload_id: str, duration_s: float, *, poster_upload_id: str | None = None,
                preview_upload_id: str | None = None, segments: list[dict] | None = None, job_id: str | None = None) -> dict:
        body: dict[str, Any] = {"edit_id": edit_id, "number": number, "video_upload_id": video_upload_id, "duration_s": duration_s}
        for k, v in (("poster_upload_id", poster_upload_id), ("preview_upload_id", preview_upload_id),
                     ("segments", segments), ("job_id", job_id)):
            if v:
                body[k] = v
        return self._json("POST", f"{STUDIO}/versions", body)

    # ---------- footage, library ----------
    def footage_index(self, clip_id: str, body: dict) -> dict:
        return self._json("POST", f"{STUDIO}/footage/{clip_id}/index", body)

    def skills_sync(self, skills: list[dict]) -> dict:
        return self._json("POST", f"{STUDIO}/skills", {"skills": skills[:200]})

    def style_source(self, source_id: str, state: str, **fields: Any) -> dict:
        return self._json("PATCH", f"{STUDIO}/style-sources/{source_id}", {"state": state, **{k: v for k, v in fields.items() if v is not None}})

    def style_demo(self, style_id: str, version: int, edit_id: str, gate_report: Any) -> dict:
        return self._json("POST", f"{STUDIO}/styles/{style_id}/demo", {"version": version, "edit_id": edit_id, "gate_report": gate_report})

    def asset_used(self, asset_id: str, job_id: str) -> None:
        self.request("POST", f"{STUDIO}/assets/{asset_id}/used", {"job_id": job_id})

    # ---------- files ----------
    def download(self, url: str, dest: Path, sha256: str | None = None) -> Path:
        """Fetch a signed media link (relative to the API, or absolute). Signed links are capabilities: the
        machine token is never sent with them."""
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".part")
        target = self._url(url)
        last: Exception | None = None
        for attempt in range(self.retries + 1):
            h = hashlib.sha256()
            try:
                req = urllib.request.Request(target, method="GET")
                with urllib.request.urlopen(req, timeout=self.timeout) as res, open(tmp, "wb") as out:
                    while True:
                        b = res.read(1 << 20)
                        if not b:
                            break
                        h.update(b)
                        out.write(b)
                if sha256 and h.hexdigest() != sha256.lower():
                    raise ProtocolError(0, "sha256_mismatch", f"{dest.name} arrived with a different sha256", url_path(url))
                os.replace(tmp, dest)
                return dest
            except urllib.error.HTTPError as e:
                last = ProtocolError(e.code, "download_failed", f"HTTP {e.code}", url_path(url))
                if e.code < 500 and e.code != 429:
                    break
            except (urllib.error.URLError, OSError) as e:
                last = NetworkError(url_path(url), str(getattr(e, "reason", e)))
            if attempt < self.retries:
                self.sleep(self.backoff * (2 ** attempt))
        tmp.unlink(missing_ok=True)
        raise last or NetworkError(url_path(url), "download failed")

    def bundle(self, dest: Path) -> Path:
        """GET /bundle answers 302 to the signed bundle link; follow it without the token."""
        r = self.request("GET", f"{STUDIO}/bundle")
        loc = r.headers.get("location")
        if r.status not in (301, 302, 303, 307, 308) or not loc:
            raise ProtocolError(r.status, "no_redirect", "the bundle route didn't redirect", f"{STUDIO}/bundle")
        return self.download(loc, dest)


def url_path(url: str) -> str:
    """A link without its query or token, safe to log."""
    p = urllib.parse.urlsplit(url).path
    return p.rsplit("/", 1)[0] + "/…" if "/media/" in p else p
