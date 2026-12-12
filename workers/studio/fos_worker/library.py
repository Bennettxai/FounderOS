"""The local library a job runs in (spec/modules/M02-studio.md 6.17).

`~/fos-work/<ws>/library/` is laid out the way glassjaw expects its Content
Library: `02 Raw Footage/<shoot>/`, `03 Projects/_handoff/<job>/{job,graded}`
and `04 Finals/`. An rclone `alias` remote named `fos` points at it, so
glassjaw's rclone fetch, upload and handoff calls stay on this machine.
Footage arrives from signed URLs before the session starts.
"""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

from fos_worker import config
from fos_worker.protocol import Client

RAW = "02 Raw Footage"
PROJECTS = "03 Projects"
HANDOFF = "03 Projects/_handoff"
FINALS = "04 Finals"
_SAFE = re.compile(r"[^A-Za-z0-9 ._()-]+")


def safe_name(name: str, fallback: str = "file") -> str:
    """A file or folder name that can't climb out of its folder."""
    n = _SAFE.sub("_", (name or "").replace("/", "_").replace("\\", "_")).strip(" .")
    return n[:120] or fallback


class Library:
    def __init__(self, workspace: str, root: Path | None = None):
        self.workspace = workspace
        self.root = Path(root) if root else config.work_root() / safe_name(workspace) / "library"

    def prepare(self) -> "Library":
        for sub in (RAW, HANDOFF, FINALS):
            (self.root / sub).mkdir(parents=True, exist_ok=True)
        return self

    def shoot_dir(self, shoot: str | None) -> Path:
        return self.root / RAW / safe_name(shoot or "unsorted", "unsorted")

    def handoff_dir(self, job: str, part: str) -> Path:
        if part not in ("job", "graded"):
            raise ValueError(part)
        return self.root / HANDOFF / safe_name(job, "job") / part

    def resolve(self, rel: str) -> Path:
        """A path glassjaw names relative to the media root, refused if it leaves the library."""
        p = Path(rel)
        p = p if p.is_absolute() else self.root / p
        p = p.resolve()
        if p != self.root.resolve() and self.root.resolve() not in p.parents:
            raise PermissionError(f"{rel} is outside the library")
        return p

    def rclone_config(self, path: Path) -> Path:
        """An rclone config with one alias remote `fos` at the library root (GLASSJAW_DRIVE_REMOTE=fos:)."""
        config.write_private(path, f"[fos]\ntype = alias\nremote = {self.root}\n")
        return path

    def fetch_inputs(self, client: Client, inputs: list[dict], on_file=None) -> list[Path]:
        """Download each input into its shoot folder. A file already there with the same sha256 (or, without one,
        the same size) is kept."""
        out = []
        for i, inp in enumerate(inputs or []):
            dest = self.shoot_dir(inp.get("shoot_id")) / safe_name(inp.get("filename") or f"clip-{i}")
            want_sha = (inp.get("sha256") or "").lower() or None
            if dest.exists() and _same(dest, want_sha, inp.get("size_bytes")):
                out.append(dest)
                continue
            if not inp.get("url"):
                raise FileNotFoundError(f"{inp.get('filename')} has no download link")
            client.download(inp["url"], dest, want_sha)
            if on_file:
                on_file(i + 1, len(inputs), dest)
            out.append(dest)
        return out


def _same(p: Path, sha: str | None, size: int | None) -> bool:
    if sha:
        h = hashlib.sha256()
        with open(p, "rb") as fh:
            for b in iter(lambda: fh.read(1 << 20), b""):
                h.update(b)
        return h.hexdigest() == sha
    return size is not None and p.stat().st_size == size
