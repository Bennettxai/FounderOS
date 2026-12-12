"""Style training: the skill_train and skill_revise jobs (spec/modules/M02-studio.md 6.8, 6.17, item M02-W07).

1. fetch sources   each source of the style: a link is fetched with yt-dlp (its length is
                   checked before the download; over 900 s is refused), an upload is downloaded
                   from its signed link. Every source is reported through
                   PATCH /style-sources/:id (fetching, then fetched with its length and, for a
                   link, the upload of what was fetched; or failed with the reason). Go
                   answers 409 source_too_long over 15 minutes.
2. demo edit       one Claude Code session in the pipeline checkout (the same path as an edit,
                   through the shim) studies the sources and renders a demo edit, which it
                   registers as a version of the job's demo edit.
3. register        POST /styles/:id/demo {version, edit_id, gate_report}; the style moves to
                   review for a person to approve.

Live pieces: fetching from Instagram, TikTok, YouTube and the rest needs the network
(yt-dlp); the demo edit needs Claude Code signed in (CLAUDE_CODE_OAUTH_TOKEN on a cloud box).
"""

from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from fos_worker.library import Library, safe_name
from fos_worker.progress import Reporter
from fos_worker.protocol import Client, ProtocolError

PHASES = ["fetch sources", "demo edit", "register"]
MAX_SOURCE_S = 900
YTDLP_FORMAT = "bv*[height<=1080]+ba/b[height<=1080]/b"


class TrainError(Exception):
    pass


@dataclass
class Fetched:
    id: str
    state: str  # fetched | failed
    path: Path | None = None
    duration_s: float | None = None
    error: str | None = None


@dataclass
class TrainTools:
    ytdlp: str | None = field(default_factory=lambda: shutil.which("yt-dlp"))
    ffprobe: str | None = field(default_factory=lambda: shutil.which("ffprobe"))


def _duration(path: Path, tools: TrainTools) -> float | None:
    if not tools.ffprobe:
        return None
    r = subprocess.run([tools.ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                       capture_output=True, text=True, timeout=120)
    try:
        return round(float(r.stdout.strip()), 2)
    except ValueError:
        return None


def link_length(url: str, tools: TrainTools) -> float | None:
    """The length yt-dlp reports before downloading (None when the site doesn't say)."""
    r = subprocess.run([tools.ytdlp, "--dump-single-json", "--no-playlist", "--no-warnings", "--skip-download", url],
                       capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        raise TrainError((r.stderr.strip().splitlines() or ["yt-dlp couldn't read the link"])[-1][:300])
    try:
        d = json.loads(r.stdout).get("duration")
        return float(d) if d is not None else None
    except ValueError:
        return None


def fetch_link(url: str, dest_dir: Path, stem: str, tools: TrainTools) -> Path:
    dest_dir.mkdir(parents=True, exist_ok=True)
    r = subprocess.run([tools.ytdlp, "--no-playlist", "--no-warnings", "--no-progress", "-f", YTDLP_FORMAT, "--merge-output-format", "mp4",
                        "-o", str(dest_dir / f"{stem}.%(ext)s"), url], capture_output=True, text=True, timeout=3600)
    files = sorted(p for p in dest_dir.glob(f"{stem}.*") if not p.name.endswith((".part", ".ytdl")))
    if r.returncode != 0 or not files:
        raise TrainError((r.stderr.strip().splitlines() or ["yt-dlp couldn't fetch the link"])[-1][:300])
    return files[0]


def _report(client: Client, sid: str, state: str, **kw) -> str | None:
    """PATCH the source; returns Go's refusal code, if any."""
    try:
        client.style_source(sid, state, **kw)
        return None
    except ProtocolError as e:
        return e.code or str(e.status)


def fetch_sources(client: Client, sources: list[dict], dest: Path, *, tools: TrainTools | None = None,
                  rep: Reporter | None = None, cancelled: Callable[[], bool] = lambda: False) -> list[Fetched]:
    tools = tools or TrainTools()
    out: list[Fetched] = []
    for n, src in enumerate(sources):
        if cancelled():
            raise InterruptedError()
        sid, kind = str(src["id"]), src.get("kind") or "link"
        _report(client, sid, "fetching")
        stem = safe_name(sid, "source")
        try:
            if kind == "link":
                if not tools.ytdlp:
                    raise TrainError("Not configured: yt-dlp isn't installed on this worker")
                url = str(src.get("url") or "")
                length = link_length(url, tools)
                if length is not None and length > MAX_SOURCE_S:
                    _report(client, sid, "failed", duration_s=length, error="Over 15 minutes")
                    out.append(Fetched(sid, "failed", None, length, "Over 15 minutes"))
                    continue
                path = fetch_link(url, dest, stem, tools)
            else:
                link = src.get("file_url") or src.get("download_url")
                if not link:
                    raise TrainError("the source has no download link")
                path = client.download(link, dest / f"{stem}{Path(str(src.get('name') or '')).suffix or '.mp4'}")
            length = _duration(path, tools)
            if length is not None and length > MAX_SOURCE_S:
                _report(client, sid, "failed", duration_s=length, error="Over 15 minutes")
                out.append(Fetched(sid, "failed", path, length, "Over 15 minutes"))
                continue
            up = client.upload(path, path.name, "video/mp4") if kind == "link" else None
            refused = _report(client, sid, "fetched", duration_s=length, upload_id=up)
            if refused:
                out.append(Fetched(sid, "failed", path, length, refused))
            else:
                out.append(Fetched(sid, "fetched", path, length))
        except (TrainError, ProtocolError, subprocess.TimeoutExpired, OSError) as e:
            msg = str(getattr(e, "message", None) or e)[:300]
            _report(client, sid, "failed", error=msg)
            out.append(Fetched(sid, "failed", None, None, msg))
        if rep:
            rep.update("steps", n + 1, len(sources))
    return out


def brief(job: dict, fetched: list[Fetched], *, shim_url: str, token: str, library_root: str) -> str:
    st = job.get("style") or {}
    edit = job.get("edit_id") or "(none)"
    ok = [f for f in fetched if f.state == "fetched" and f.path]
    lines = [
        f"You are a FounderOS Studio editing machine, training the style {st.get('name') or '(new)'} (job {job.get('ref')}, {job.get('kind')}).",
        "",
        f"What the style is for: {(job.get('ask') or '').strip() or '-'}",
        f"Format: {job.get('format') or 'short-form'}",
    ]
    if st.get("notes"):
        lines.append(f"Style notes: {st['notes']}")
    lines += ["", "The style's sources (study their pacing, cuts, captions, motion and sound):"]
    lines += [f"- {f.path} ({f.duration_s or '?'} s)" for f in ok]
    if job.get("brief"):
        lines += ["", "Rules from FounderOS:", str(job["brief"]).strip()]
    lines += [
        "", "How to work:",
        "- Study the sources, then make a short demo edit in this style from the footage in the library root's 02 Raw Footage/.",
        f"- Library root (GLADOS_MEDIA_ROOT): {library_root}",
        f"- Run every pipeline command through the live wrapper: uv run python -m glassjaw.live run --request {job.get('ref')} --edit {edit} --kind {job.get('kind')} -- <glassjaw args>",
        "- When the demo is rendered, register it as a version of the demo edit, then stop (paths are relative to the library root):",
        f"    curl {shim_url}/api/webhooks/glassjaw/versions -sS -X POST -H 'authorization: Bearer {token}' -H 'content-type: application/json'"
        f" -d '{json.dumps({'editId': edit, 'number': '<n>', 'videoPath': '04 Finals/<file>.mp4', 'durationS': '<seconds>'})}'",
        "- Do not edit motion/, glassjaw/split.py or glassjaw/trials.py.",
        "- If you cannot do it, say why in one line as the last line of your answer.",
    ]
    return "\n".join(lines)[:12_000] + "\n"


def gate_report(fetched: list[Fetched], demo_version: int | None, session_s: float | None) -> dict:
    return {
        "sources": [{"id": f.id, "state": f.state, "duration_s": f.duration_s, "error": f.error} for f in fetched],
        "fetched": sum(1 for f in fetched if f.state == "fetched"),
        "refused": sum(1 for f in fetched if f.state == "failed"),
        "total_s": round(sum(f.duration_s or 0 for f in fetched if f.state == "fetched"), 1),
        "demo_version": demo_version,
        "claude_session_s": session_s,
    }


def sources_dir(lib: Library, job: dict) -> Path:
    st = job.get("style") or {}
    return lib.root / "03 Projects" / "_styles" / safe_name(str(st.get("id") or job["id"]), "style") / "sources"


def check_claim(job: dict) -> str | None:
    """What the claim must carry for training; None when it has it."""
    if not (job.get("style") or {}).get("id"):
        return "FounderOS sent no style with this training job."
    if not job.get("sources"):
        return "FounderOS sent no training sources with this job."
    return None
