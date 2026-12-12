"""The editing skills a worker carries, and the skills sync (POST /skills).

A skill is `skills/<slug>/SKILL.md` in the pipeline checkout. Its version is
the one glassjaw computes (glassjaw/skills.py at the pinned SHA): sha256 over
the folder's files, sorted by relative path, each as path, NUL, bytes, NUL;
the first 12 hex. Go pins that version on each job and refuses a claim when
it changed (6.4 check 11), so the two must agree byte for byte.
"""

from __future__ import annotations

import hashlib
import re
from pathlib import Path

MAX_BODY = 256 * 1024
MAX_SKILLS = 200
_FRONT = re.compile(r"^---\n(.*?)\n---\n", re.S)


def version(folder: Path) -> str:
    h = hashlib.sha256()
    for f in sorted(p for p in folder.rglob("*") if p.is_file()):
        h.update(str(f.relative_to(folder)).encode() + b"\0" + f.read_bytes() + b"\0")
    return h.hexdigest()[:12]


def _front(text: str) -> dict[str, str]:
    m = _FRONT.match(text)
    out: dict[str, str] = {}
    for line in m.group(1).splitlines() if m else []:
        k, _, v = line.partition(":")
        if k.strip() in ("name", "description"):
            out[k.strip()] = v.strip().strip('"')
    return out


def manifest(root: Path) -> list[dict]:
    """One row per skill folder with a SKILL.md: slug, name, description (1,000), version, body (256 KB)."""
    root = Path(root)
    if not root.is_dir():
        return []
    out = []
    for d in sorted(p for p in root.iterdir() if p.is_dir() and (p / "SKILL.md").is_file()):
        body = (d / "SKILL.md").read_text(encoding="utf-8", errors="replace")
        meta = _front(body)
        out.append({"slug": d.name, "name": meta.get("name") or d.name, "description": (meta.get("description") or "")[:1000],
                    "version": version(d), "body": body.encode()[:MAX_BODY].decode("utf-8", "ignore")})
    return out[:MAX_SKILLS]


def check(wanted: list[dict], root: Path) -> str | None:
    """None when every pinned skill is here at its pinned version; else the reason the job stops."""
    have = {m["slug"]: m["version"] for m in manifest(root)}
    for s in wanted or []:
        slug, ver = s.get("slug"), s.get("version")
        if slug not in have:
            return f"{slug} is not on this worker. Update the worker, then queue it again"
        if ver and have[slug] != ver:
            return f"{slug} changed since this was queued. Queue it again to use the new version"
    return None
