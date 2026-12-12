"""`fos-worker`: the Studio worker adapter's command line (spec/modules/M02-studio.md 6.17)."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from fos_worker import VERSION, config, doctor, skills


def _client(cfg: config.Config):
    from fos_worker.protocol import Client

    return Client(cfg.api_url, cfg.token, log=lambda m: print(f"[fos-worker] {m}", file=sys.stderr))


def cmd_run(a) -> int:
    from fos_worker import run

    return run.main(a.job)


def cmd_doctor(a) -> int:
    declared = [c for c in (a.caps or "").split(",") if c] or None
    fake = os.environ.get("FOS_WORKER_FAKE")
    try:
        cfg = config.load()
        declared = declared or cfg.caps or None
        fake = fake or cfg.fake
    except config.ConfigError:
        pass
    rep = doctor.fake(fake, declared) if fake else doctor.run(bundle=Path(a.bundle) if a.bundle else None, declared=declared)
    if a.json:
        print(json.dumps({k: rep[k] for k in ("ok", "version", "failing", "caps")}))
        return 0
    for name, ok in rep["checks"].items():
        print(f"{'ok' if ok else 'FAIL':>4}  {name}")
    print(f"caps: {', '.join(rep['caps']) or 'none'}   version: {rep['version']}")
    return 0 if rep["ok"] else 1


def cmd_fake(a) -> int:
    from fos_worker.fake import FakeWorker, valid_scenario
    from fos_worker.protocol import Client

    if not valid_scenario(a.scenario):
        print(f"unknown scenario {a.scenario}", file=sys.stderr)
        return 2
    if a.api:
        token = os.environ.get("FOS_WORKER_TOKEN", "")
        if not token.startswith("fosw_"):
            print("set FOS_WORKER_TOKEN to the machine token (it is never taken on the command line)", file=sys.stderr)
            return 2
        client = Client(a.api, token)
    else:
        client = _client(config.load())
    caps = [c for c in (a.caps or "").split(",") if c] or None
    w = FakeWorker(client, a.scenario, caps=caps, beat_s=a.beat, poll_s=a.poll, tick=a.tick, once=a.once,
                   log=lambda m: print(m, flush=True))
    return w.serve()


def cmd_sync_skills(a) -> int:
    root = Path(a.root) if a.root else doctor.bundle_dir() / "glassjaw" / "skills"
    rows = skills.manifest(root)
    out = _client(config.load()).skills_sync(rows)
    print(json.dumps({"synced": len(rows), **out}))
    return 0


def cmd_smoke(a) -> int:
    rep = doctor.run(bundle=Path(a.bundle) if a.bundle else None)
    for name, ok in rep["checks"].items():
        print(f"[smoke] {'ok  ' if ok else 'FAIL'} {name}", flush=True)
    if not rep["ok"]:
        return 1
    checkout = (Path(a.bundle) if a.bundle else doctor.bundle_dir()) / "glassjaw"
    r = subprocess.run([str(checkout / ".venv" / "bin" / "python"), "-m", "glassjaw.cli", "formats"], cwd=checkout, capture_output=True, text=True)
    print(f"[smoke] {'ok  ' if r.returncode == 0 else 'FAIL'} glassjaw formats", flush=True)
    return 0 if r.returncode == 0 else 1


def cmd_setup(a) -> int:
    """Install the pipeline's own dependencies inside the bundle (idempotent): uv sync, npm ci, the Remotion browser."""
    checkout = (Path(a.bundle) if a.bundle else doctor.bundle_dir()) / "glassjaw"
    if not (checkout / "pyproject.toml").is_file():
        print(f"no pipeline checkout at {checkout}", file=sys.stderr)
        return 1
    steps = []
    if shutil.which("uv"):
        steps.append(["uv", "sync", "--frozen", "--project", str(checkout)])
    motion = checkout / "motion"
    if (motion / "package-lock.json").is_file() and shutil.which("npm"):
        steps.append(["npm", "ci", "--prefix", str(motion), "--no-audit", "--no-fund"])
        steps.append(["npx", "--prefix", str(motion), "remotion", "browser", "ensure"])
    rc = 0
    for argv in steps:
        print("[setup] " + " ".join(argv[:3]), flush=True)
        r = subprocess.run(argv, cwd=motion if argv[0] == "npx" else checkout)
        rc = rc or r.returncode
    return rc


def cmd_version(_a) -> int:
    rel = doctor.bundle_release(doctor.bundle_dir())
    print(json.dumps({"adapter": VERSION, "release": rel}))
    return 0


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="fos-worker", description="FounderOS Studio worker adapter")
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run", help="run one claimed job (the watcher starts this)")
    r.add_argument("--job", required=True)
    r.set_defaults(fn=cmd_run)
    d = sub.add_parser("doctor", help="the Studio self-check: caps and failing checks")
    d.add_argument("--json", action="store_true")
    d.add_argument("--bundle")
    d.add_argument("--caps", help="comma-separated caps to check (default: what this machine can offer)")
    d.set_defaults(fn=cmd_doctor)
    f = sub.add_parser("fake", help="the fake worker (6.16): beats, polls, claims and walks every phase")
    f.add_argument("--scenario", default="ok")
    f.add_argument("--caps")
    f.add_argument("--api", help="the FounderOS API (the token comes from FOS_WORKER_TOKEN); default: worker.json")
    f.add_argument("--once", action="store_true", help="exit after one job")
    f.add_argument("--beat", type=float, default=15.0)
    f.add_argument("--poll", type=float)
    f.add_argument("--tick", type=float, default=0.05)
    f.set_defaults(fn=cmd_fake)
    s = sub.add_parser("sync-skills", help="send the bundle's skills manifest to FounderOS")
    s.add_argument("--root")
    s.set_defaults(fn=cmd_sync_skills)
    sm = sub.add_parser("smoke", help="the tools answer and the pipeline runs")
    sm.add_argument("--bundle")
    sm.set_defaults(fn=cmd_smoke)
    su = sub.add_parser("setup", help="install the pipeline's dependencies inside the bundle")
    su.add_argument("--bundle")
    su.set_defaults(fn=cmd_setup)
    v = sub.add_parser("version")
    v.set_defaults(fn=cmd_version)
    a = p.parse_args(argv)
    try:
        return a.fn(a)
    except config.ConfigError as e:
        print(f"fos-worker: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
