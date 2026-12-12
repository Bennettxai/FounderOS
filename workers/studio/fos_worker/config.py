"""worker.json and the worker's local folders.

worker.json is written by M06's install script or the desktop app's
installLocal bridge, mode 0600, and read by both the Go watcher and this
package: {api_url, token, caps?, fake?, worker_cmd?}.
"""

from __future__ import annotations

import json
import os
import re
import stat
import sys
from dataclasses import dataclass, field
from pathlib import Path

TOKEN = re.compile(r"^fosw_([0-9a-f]{32})_[A-Za-z0-9_-]{20,}$")


class ConfigError(Exception):
    pass


def default_config_path() -> Path:
    if os.environ.get("FOS_WORKER_CONFIG"):
        return Path(os.environ["FOS_WORKER_CONFIG"]).expanduser()
    home = Path.home()
    if sys.platform == "darwin":
        return home / "Library" / "Application Support" / "FounderOS" / "worker.json"
    return home / ".config" / "founderos" / "worker.json"


def state_dir() -> Path:
    """Where pending finishes, claims, job logs and bundles live (6.17: ~/.fos-worker)."""
    return Path(os.environ.get("FOS_WORKER_STATE") or Path.home() / ".fos-worker").expanduser()


def work_root() -> Path:
    """The parent of each workspace's library (6.17: ~/fos-work/<ws>/library)."""
    return Path(os.environ.get("FOS_WORK_ROOT") or Path.home() / "fos-work").expanduser()


def workspace_of(token: str) -> str:
    """The workspace id a machine token names (M06 5.3: fosw_<ws 32 hex>_<secret>)."""
    m = TOKEN.match(token or "")
    if not m:
        raise ConfigError("the machine token isn't a FounderOS token (fosw_<workspace>_<secret>)")
    h = m.group(1)
    return f"{h[0:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:32]}"


def token_hint(token: str) -> str:
    """The last 4 characters, the only part of a token that is ever shown or logged."""
    return "ending " + token[-4:] if token and len(token) > 8 else "unset"


@dataclass
class Config:
    api_url: str
    token: str
    caps: list[str] = field(default_factory=list)
    fake: str | None = None
    # Job kinds that run for real even with a fake scenario on (tests: a real footage_index).
    real_kinds: list[str] = field(default_factory=list)
    path: Path | None = None

    @property
    def workspace(self) -> str:
        return workspace_of(self.token)

    def __repr__(self) -> str:  # never print the token
        return f"Config(api_url={self.api_url!r}, token={token_hint(self.token)!r}, caps={self.caps!r}, fake={self.fake!r})"


def load(path: Path | None = None) -> Config:
    p = Path(path) if path else default_config_path()
    try:
        st = p.stat()
    except OSError as e:
        raise ConfigError(f"{p}: {e.strerror or e}") from None
    if stat.S_IMODE(st.st_mode) & 0o077:
        raise ConfigError(f"{p} is readable by others (mode {stat.S_IMODE(st.st_mode):o}); run chmod 600 on it")
    try:
        raw = json.loads(p.read_text())
    except ValueError as e:
        raise ConfigError(f"{p}: {e}") from None
    api, token = str(raw.get("api_url") or "").rstrip("/"), str(raw.get("token") or "")
    if not api or not token.startswith("fosw_"):
        raise ConfigError("worker.json needs api_url and a fosw_ token")
    caps = [str(c) for c in raw.get("caps") or [] if isinstance(c, str)]
    fake = os.environ.get("FOS_WORKER_FAKE") or raw.get("fake") or None
    real = [k for k in (os.environ.get("FOS_WORKER_REAL_KINDS") or "").split(",") if k] or \
        [str(k) for k in raw.get("real_kinds") or [] if isinstance(k, str)]
    return Config(api_url=api, token=token, caps=caps, fake=fake, real_kinds=real, path=p)


def write_private(path: Path, data: dict | str) -> None:
    """Write a file only this user can read (0600), atomically."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    text = data if isinstance(data, str) else json.dumps(data, indent=2)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(text)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)
