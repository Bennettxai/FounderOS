"""The grade handoff through FounderOS storage (spec/modules/M02-studio.md 6.6).

A cloud worker can't run DaVinci Resolve. It renders to the preview, packs
its job folder (no renders, no graded) as job.tgz, uploads it and asks Go for
a `grade` job. A Mac with Resolve claims that job, unpacks job.tgz, grades,
and uploads graded.tgz to the upload Go opened for it. When the grade is
done, the parent pulls graded.tgz and renders the final.

Folders follow glassjaw's handoff layout under the library root:
`03 Projects/_handoff/<job>/job/` and `.../graded/`.
"""

from __future__ import annotations

import re
import tarfile
import time
from pathlib import Path
from typing import Callable

from fos_worker.library import Library
from fos_worker.protocol import Client

GRADE_TIMEOUT_S = 6 * 3600
_JOB = re.compile(r"\bjob\s+([A-Za-z0-9._-]+)")


class HandoffError(Exception):
    pass


def job_name_from_ask(ask: str | None, fallback: str) -> str:
    m = _JOB.search(ask or "")
    return m.group(1) if m else fallback


def pack(folder: Path, out: Path, exclude: tuple[str, ...] = ()) -> Path:
    folder = Path(folder)
    if not folder.is_dir():
        raise HandoffError(f"nothing to hand off: {folder} is missing")
    out.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(out, "w:gz") as tar:
        for p in sorted(folder.rglob("*")):
            rel = p.relative_to(folder)
            if rel.parts and rel.parts[0] in exclude:
                continue
            if p.is_symlink():
                continue
            tar.add(p, arcname=str(rel), recursive=False)
    return out


def unpack(tgz: Path, dest: Path) -> Path:
    """Extract regular files and folders only, never outside dest."""
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    root = dest.resolve()
    with tarfile.open(tgz, "r:gz") as tar:
        for m in tar.getmembers():
            target = (dest / m.name).resolve()
            if target != root and root not in target.parents:
                raise HandoffError(f"{m.name} would land outside the handoff folder")
            if not (m.isfile() or m.isdir()):
                raise HandoffError(f"{m.name} is a link or device; refused")
        tar.extractall(dest, filter="data")
    return dest


# ---------- the cloud worker (parent) ----------
def request_grade(client: Client, lib: Library, parent_id: str, job_name: str, work: Path) -> dict:
    """Pack _handoff/<job>/job as job.tgz, upload it, then ask Go for the grade job."""
    tgz = pack(lib.handoff_dir(job_name, "job"), work / "job.tgz", exclude=("renders", "graded"))
    up = client.upload(tgz, "job.tgz", "application/gzip")
    return client.request_grade(parent_id, ask=f"job {job_name}", job_upload_id=up)


def wait_grade(client: Client, grade_id: str, *, timeout_s: float = GRADE_TIMEOUT_S, poll_s: float = 15.0,
               sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic,
               stop: Callable[[], bool] = lambda: False) -> dict:
    deadline = clock() + timeout_s
    while clock() < deadline:
        if stop():
            raise HandoffError("cancelled while waiting for the grade")
        st = client.job_status(grade_id)
        if st.get("status") == "done":
            return st
        if st.get("status") in ("failed", "cancelled"):
            raise HandoffError(f"the grade {st['status']}: {st.get('reason') or ''}".strip())
        sleep(poll_s)
    raise HandoffError("gave up waiting for the grade after 6 h")


def pull_graded(client: Client, lib: Library, parent_id: str, job_name: str, work: Path) -> Path:
    h = (client.inputs(parent_id).get("handoff") or {})
    url = h.get("graded_url")
    if not url:
        raise HandoffError("the grade is done but graded.tgz isn't there yet")
    tgz = client.download(url, work / "graded.tgz")
    return unpack(tgz, lib.handoff_dir(job_name, "graded"))


# ---------- the Mac (grade job) ----------
def fetch_job(client: Client, lib: Library, handoff: dict, job_name: str, work: Path) -> Path:
    url = (handoff or {}).get("job_url")
    if not url:
        raise HandoffError("the grade job has no job.tgz to grade")
    tgz = client.download(url, work / "job.tgz")
    return unpack(tgz, lib.handoff_dir(job_name, "job"))


def push_graded(client: Client, lib: Library, handoff: dict, job_name: str, work: Path) -> str:
    upload_id = (handoff or {}).get("graded_put_upload_id")
    if not upload_id:
        raise HandoffError("FounderOS gave no upload for graded.tgz")
    tgz = pack(lib.handoff_dir(job_name, "graded"), work / "graded.tgz")
    client.upload_parts(upload_id, tgz)
    return upload_id
