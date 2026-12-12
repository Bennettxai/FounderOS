"""`fos-worker run --job <id>`: the contract with the Go watcher (claim.json in, result.json out, exit codes, SIGTERM)."""

import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

from fos_worker import config, skills

ROOT = Path(__file__).resolve().parents[1]


def write_config(tmp_path, mock, token, **extra):
    p = Path(os.environ["FOS_WORKER_CONFIG"])
    config.write_private(p, {"api_url": mock.url, "token": token, **extra})
    return p


def write_claim(claim):
    d = config.state_dir() / "jobs" / claim["id"]
    d.mkdir(parents=True, exist_ok=True)
    (d / "claim.json").write_text(json.dumps({"job": claim}))
    return d


def spawn(job_id, **env):
    return subprocess.Popen([sys.executable, "-m", "fos_worker", "run", "--job", job_id], cwd=ROOT,
                            env={**os.environ, **env}, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, start_new_session=True)


def test_fake_run_writes_result_done(mock, worker, tmp_path):
    token, c = worker
    write_config(tmp_path, mock, token)
    claim = c.claim(mock.add_job("start_edit")["id"])
    d = write_claim(claim)
    p = spawn(claim["id"], FOS_WORKER_FAKE="ok")
    out, _ = p.communicate(timeout=60)
    assert p.returncode == 0, out
    assert json.loads((d / "result.json").read_text()) == {"status": "done"}
    assert oct((d / "result.json").stat().st_mode & 0o777) == "0o600"
    assert mock.versions and mock.jobs[claim["id"]]["status"] == "running"  # the watcher finishes, not the runner
    assert token.encode() not in out


def test_fake_run_failed_exit_1(mock, worker, tmp_path):
    token, c = worker
    write_config(tmp_path, mock, token)
    claim = c.claim(mock.add_job("start_edit")["id"])
    d = write_claim(claim)
    p = spawn(claim["id"], FOS_WORKER_FAKE="fail_at:transcribe")
    p.communicate(timeout=60)
    assert p.returncode == 1
    assert json.loads((d / "result.json").read_text()) == {"status": "failed", "reason": "The fake worker failed at transcribe."}


def test_sigterm_cancels_exit_130(mock, worker, tmp_path):
    token, c = worker
    write_config(tmp_path, mock, token)
    claim = c.claim(mock.add_job("start_edit")["id"])
    d = write_claim(claim)
    p = spawn(claim["id"], FOS_WORKER_FAKE="cancel")
    for _ in range(300):
        steps = mock.runs[claim["run_id"]]["steps"]
        if steps and steps[-1][0] == "conform":
            break
        time.sleep(0.02)
    os.killpg(p.pid, signal.SIGTERM)
    p.communicate(timeout=30)
    assert p.returncode == 130
    assert json.loads((d / "result.json").read_text())["status"] == "cancelled"


def test_real_run_without_a_bundle_fails_honestly(mock, worker, tmp_path):
    token, c = worker
    write_config(tmp_path, mock, token)
    claim = c.claim(mock.add_job("start_edit")["id"])
    d = write_claim(claim)
    p = spawn(claim["id"])
    p.communicate(timeout=60)
    assert p.returncode == 1
    assert json.loads((d / "result.json").read_text())["reason"] == "The render pipeline isn't installed on this worker yet. It installs between jobs."


def test_real_run_refuses_a_changed_skill(mock, worker, tmp_path, monkeypatch):
    token, c = worker
    write_config(tmp_path, mock, token)
    bundle = Path(os.environ["FOS_WORKER_BUNDLE"])
    (bundle / "glassjaw" / "glassjaw").mkdir(parents=True)
    (bundle / "glassjaw" / "glassjaw" / "live.py").write_text("")
    sk = bundle / "glassjaw" / "skills" / "brody-dialogue-cut"
    sk.mkdir(parents=True)
    (sk / "SKILL.md").write_text("---\nname: brody-dialogue-cut\n---\nnew text\n")
    claim = c.claim(mock.add_job("start_edit", skills=[{"slug": "brody-dialogue-cut", "version": "000000000000"}])["id"])
    d = write_claim(claim)
    p = spawn(claim["id"])
    p.communicate(timeout=60)
    assert json.loads((d / "result.json").read_text())["reason"] == "brody-dialogue-cut changed since this was queued. Queue it again to use the new version"


def test_real_run_with_a_stub_claude(mock, worker, tmp_path):
    """The real path end to end with a stand-in `claude` that does what the brief says: it calls the shim to mark the
    note and register the version. No model, no pipeline render."""
    token, c = worker
    write_config(tmp_path, mock, token)
    bundle = Path(os.environ["FOS_WORKER_BUNDLE"])
    (bundle / "glassjaw" / "glassjaw").mkdir(parents=True)
    (bundle / "glassjaw" / "glassjaw" / "live.py").write_text("")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    stub = bin_dir / "claude"
    stub.write_text(f"""#!{sys.executable}
import json, os, re, shutil, sys, urllib.request
assert sys.argv[1] == "-p" and "--dangerously-skip-permissions" not in sys.argv
brief = sys.argv[2]
url, tok = os.environ["GLADOS_URL"], os.environ["GLASSJAW_WORKER_TOKEN"]
def call(m, route, body):
    r = urllib.request.Request(url + "/api/webhooks/glassjaw/" + route, method=m, data=json.dumps(body).encode(),
                               headers={{"authorization": "Bearer " + tok, "content-type": "application/json"}})
    return urllib.request.urlopen(r).status
note = re.search(r"- note (\\S+) ", brief).group(1)
call("PATCH", "notes/" + note, {{"status": "fixing"}})
root = os.environ["GLADOS_MEDIA_ROOT"]
shutil.copy({str(ROOT / 'fixtures' / 'v1.mp4')!r}, os.path.join(root, "04 Finals", "out.mp4"))
call("POST", "progress", {{"requestId": int(os.environ["GLASSJAW_REQUEST_ID"]), "phase": "final", "unit": "frames", "done": 30, "total": 30}})
call("POST", "versions", {{"editId": "X", "number": 2, "videoPath": "04 Finals/out.mp4", "durationS": 1.0}})
call("PATCH", "notes/" + note, {{"status": "fixed"}})
print("done: v2 registered")
""")
    stub.chmod(0o755)
    clip = "cccccccc-0000-0000-0000-000000000001"
    media = mock.sign(mock.put_media(b"raw footage", "C4934.MP4"))
    job = mock.add_job("revise", notes=[{"id": "aaaaaaaa-0000-0000-0000-000000000001", "at_ms": 14000, "body": "swap it"}],
                       inputs=[{"clip_id": clip, "filename": "C4934.MP4", "shoot_id": "shoot-1", "size_bytes": 11, "sha256": None, "url": media}])
    claim = c.claim(job["id"])
    d = write_claim(claim)
    p = spawn(claim["id"], PATH=f"{bin_dir}:{os.environ['PATH']}")
    out, _ = p.communicate(timeout=120)
    assert p.returncode == 0, out.decode()
    res = json.loads((d / "result.json").read_text())
    assert res["status"] == "done" and res["claude_session_s"] >= 0
    assert [r["status"] for r in mock.revisions] == ["fixing", "fixed"]
    assert mock.versions[-1]["number"] == 2 and mock.versions[-1]["edit_id"] == claim["edit_id"]
    lib = Path(os.environ["FOS_WORK_ROOT"])
    assert list(lib.rglob("02 Raw Footage/shoot-1/C4934.MP4"))[0].read_bytes() == b"raw footage"
    assert (d / "work" / "rclone.conf").read_text().startswith("[fos]\ntype = alias\nremote = ")
    assert "motion render" in [s[0] for s in mock.runs[claim["run_id"]]["steps"]]


def test_skill_versions_match_glassjaw(tmp_path):
    a = tmp_path / "skills" / "cut"
    a.mkdir(parents=True)
    (a / "SKILL.md").write_text('---\nname: "Cut"\ndescription: Cut tight\n---\nbody')
    (a / "refs").mkdir()
    (a / "refs" / "x.md").write_text("x")
    import hashlib

    h = hashlib.sha256()  # glassjaw/skills.py at 974cc95: sorted relative path, NUL, bytes, NUL
    for f in sorted(p for p in a.rglob("*") if p.is_file()):
        h.update(str(f.relative_to(a)).encode() + b"\0" + f.read_bytes() + b"\0")
    m = skills.manifest(tmp_path / "skills")
    assert m == [{"slug": "cut", "name": "Cut", "description": "Cut tight", "version": h.hexdigest()[:12], "body": (a / "SKILL.md").read_text()}]
    assert skills.check([{"slug": "cut", "version": m[0]["version"]}], tmp_path / "skills") is None
    assert "is not on this worker" in skills.check([{"slug": "nope", "version": "x"}], tmp_path / "skills")
