"""The Studio part of the watcher's self-check (spec/modules/M02-studio.md 6.17).

Caps (6.1) and the checks behind each:
  edit    the claude CLI answers and is signed in, glassjaw imports, skills are present
  render  ffmpeg, ffprobe, node with Remotion installed in motion/, a whisper.cpp model
  grade   macOS with DaVinci Resolve scripting reachable (`glassjaw doctor`'s resolve line)
  train   yt-dlp

A machine wants edit and render; train when yt-dlp is there; grade on a Mac
with Resolve installed (or exactly the caps worker.json lists). `failing`
names every check that failed for a wanted cap, `caps` are the wanted caps
whose checks all passed, and `ok` is no failing check. M06's heartbeat
carries the result; Go's release gate (6.4 check 6) reads it.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from fos_worker import VERSION, config, fake_release

RESOLVE_APP = "/Applications/DaVinci Resolve/DaVinci Resolve.app"
WHISPER_MODELS = ["~/.cache/whisper-cpp/ggml-large-v3-turbo.bin", "~/.cache/whisper/ggml-large-v3-turbo.bin", "~/.cache/whisper-cpp/ggml-base.bin"]
CAP_ORDER = ["edit", "render", "grade", "train"]


def bundle_dir() -> Path:
    return Path(os.environ.get("FOS_WORKER_BUNDLE") or config.state_dir() / "bundle" / "current").expanduser()


def bundle_release(bundle: Path) -> str | None:
    try:
        return (bundle / "RELEASE").read_text().strip() or None
    except OSError:
        return None


@dataclass
class Probe:
    """What the doctor asks the machine; tests swap each one."""
    which: Callable[[str], str | None] = shutil.which
    exists: Callable[[str], bool] = lambda p: Path(p).expanduser().exists()
    platform: str = sys.platform
    env: dict = field(default_factory=lambda: dict(os.environ))

    def run(self, argv: list[str], cwd: str | None = None, timeout: float = 60) -> tuple[int, str]:
        try:
            r = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout)
            return r.returncode, (r.stdout or "") + (r.stderr or "")
        except (OSError, subprocess.TimeoutExpired) as e:
            return 127, str(e)


def _claude_signed_in(p: Probe) -> bool:
    if p.env.get("CLAUDE_CODE_OAUTH_TOKEN") or p.env.get("ANTHROPIC_API_KEY"):
        return True
    if p.exists("~/.claude/.credentials.json"):
        return True
    if p.platform == "darwin" and p.which("security"):
        rc, _ = p.run(["security", "find-generic-password", "-s", "Claude Code-credentials"], timeout=10)
        return rc == 0
    return False


def checks(p: Probe, checkout: Path) -> dict[str, list[tuple[str, Callable[[], bool]]]]:
    py = str(checkout / ".venv" / "bin" / "python")
    whisper_model = p.env.get("GLASSJAW_WHISPER_MODEL")
    models = ([whisper_model] if whisper_model else []) + WHISPER_MODELS

    def tool(name: str, *version_args: str) -> Callable[[], bool]:
        def ok() -> bool:
            path = p.which(name)
            return bool(path) and (not version_args or p.run([path, *version_args], timeout=20)[0] == 0)
        return ok

    def glassjaw_imports() -> bool:
        if not p.exists(str(checkout / "glassjaw" / "live.py")):
            return False
        return p.run([py, "-c", "import glassjaw.pipeline, glassjaw.motion, glassjaw.transcribe, glassjaw.live"], cwd=str(checkout))[0] == 0

    def resolve_reachable() -> bool:
        if p.platform != "darwin" or not p.exists(RESOLVE_APP):
            return False
        rc, out = p.run([py, "-m", "glassjaw.cli", "doctor"], cwd=str(checkout), timeout=120)
        return any(line.split()[:2] == ["ok", "resolve"] for line in out.splitlines() if line.strip())

    return {
        "edit": [("claude", tool("claude", "--version")), ("claude_signin", lambda: _claude_signed_in(p)),
                 ("glassjaw", glassjaw_imports), ("skills", lambda: any((checkout / "skills").glob("*/SKILL.md")))],
        "render": [("ffmpeg", tool("ffmpeg")), ("ffprobe", tool("ffprobe")), ("node", tool("node")),
                   ("remotion", lambda: p.exists(str(checkout / "motion" / "node_modules" / "remotion" / "package.json"))),
                   ("whisper", lambda: bool(p.which("whisper-cli")) and any(p.exists(m) for m in models))],
        "grade": [("resolve", resolve_reachable)],
        "train": [("yt-dlp", tool("yt-dlp", "--version"))],
    }


def wanted_caps(p: Probe, declared: list[str] | None) -> list[str]:
    if declared:
        return [c for c in CAP_ORDER if c in declared]
    want = ["edit", "render"]
    if p.platform == "darwin" and p.exists(RESOLVE_APP):
        want.append("grade")
    if p.which("yt-dlp"):
        want.append("train")
    return [c for c in CAP_ORDER if c in want]


def run(*, probe: Probe | None = None, bundle: Path | None = None, declared: list[str] | None = None) -> dict:
    p = probe or Probe()
    b = Path(bundle) if bundle else bundle_dir()
    table = checks(p, b / "glassjaw")
    failing: list[str] = []
    caps: list[str] = []
    results: dict[str, bool] = {}
    for cap in wanted_caps(p, declared):
        good = True
        for name, fn in table[cap]:
            if name not in results:
                results[name] = bool(fn())
            if not results[name]:
                good = False
                if name not in failing:
                    failing.append(name)
        if good:
            caps.append(cap)
    return {"ok": not failing, "version": bundle_release(b) or f"dev-{VERSION}", "failing": failing, "caps": caps,
            "checks": results}


def fake(scenario: str | None, declared: list[str] | None = None, *, updated: bool = False) -> dict:
    """The fake worker's self-check (6.16): the release fake-<adapter version>; selfcheck_fail fails ffmpeg; behind
    reports an older release until it has updated."""
    sc = scenario or "ok"
    caps = list(declared or [c for c in (os.environ.get("FOS_WORKER_FAKE_CAPS") or "").split(",") if c]
                or ["edit", "render", "train"] + (["grade"] if sc == "grade_mac" else []))
    if sc == "selfcheck_fail":
        return {"ok": False, "version": fake_release(), "failing": ["ffmpeg"], "caps": [c for c in caps if c != "render"], "checks": {"ffmpeg": False}}
    version = "fake-0.0.0" if sc == "behind" and not updated else fake_release()
    return {"ok": True, "version": version, "failing": [], "caps": [c for c in CAP_ORDER if c in caps], "checks": {}}
