"""The Claude Code session for one job (spec/modules/M02-studio.md 6.17).

`claude -p <brief> --permission-mode acceptEdits --allowedTools ...` in the
pipeline checkout. It never uses --dangerously-skip-permissions (SPEC 0):
Bash is allowed only for `uv run` (the pipeline) and curl to the loopback
worker API.
"""

from __future__ import annotations

import os
import signal
import subprocess
import time
from dataclasses import dataclass
from pathlib import Path

ALLOWED_TOOLS = "Bash(uv run *) Bash(curl http://127.0.0.1:*) Read Edit Write Glob Grep"
FORBIDDEN = ("--dangerously-skip-permissions", "--permission-mode=bypassPermissions", "bypassPermissions")


def command(brief: str, claude: str = "claude") -> list[str]:
    argv = [claude, "-p", brief, "--permission-mode", "acceptEdits", "--allowedTools", ALLOWED_TOOLS]
    assert not any(f in a for a in argv[3:] for f in FORBIDDEN)
    return argv


def env_for(*, shim_url: str, token: str, worker_id: str, library_root: Path, rclone_conf: Path, ref: int | None,
            edit_id: str | None, base: dict | None = None) -> dict[str, str]:
    """glassjaw runs unchanged at the pinned SHA; these point it at the shim and the local library."""
    env = dict(base if base is not None else os.environ)
    for k in ("GLASSJAW_WORKER_TOKEN", "GLADOS_URL", "GLADOS_SSH"):
        env.pop(k, None)
    env.update({
        "GLADOS_URL": shim_url,
        "GLADOS_SSH": "",
        "GLASSJAW_WORKER_TOKEN": token,
        "GLASSJAW_EDITOR": worker_id,
        "GLASSJAW_LIBRARY_TEAM_DRIVE": "",
        "GLASSJAW_DRIVE_REMOTE": "fos:",
        "GLADOS_MEDIA_ROOT": str(library_root),
        "RCLONE_CONFIG": str(rclone_conf),
        "GLASSJAW_REQUEST_ID": "" if ref is None else str(ref),
        "GLASSJAW_EDIT_ID": edit_id or "",
    })
    return env


@dataclass
class Outcome:
    code: int
    seconds: float
    last_line: str
    cancelled: bool = False


class Session:
    def __init__(self, argv: list[str], cwd: Path, env: dict[str, str], log_path: Path):
        self.argv, self.cwd, self.env, self.log_path = argv, cwd, env, log_path
        self.proc: subprocess.Popen | None = None
        self.cancelled = False

    def run(self) -> Outcome:
        start = time.monotonic()
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        with open(self.log_path, "ab") as fh:
            self.proc = subprocess.Popen(self.argv, cwd=self.cwd, env=self.env, stdout=fh, stderr=subprocess.STDOUT,
                                         stdin=subprocess.DEVNULL, start_new_session=True)
            code = self.proc.wait()
        tail = ""
        try:
            lines = [ln for ln in self.log_path.read_text(errors="replace").splitlines() if ln.strip()]
            tail = lines[-1].strip() if lines else ""
        except OSError:
            pass
        return Outcome(code, time.monotonic() - start, tail[:300], self.cancelled)

    def cancel(self) -> None:
        self.cancelled = True
        if self.proc and self.proc.poll() is None:
            try:
                os.killpg(self.proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
