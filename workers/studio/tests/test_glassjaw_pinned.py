"""The shim against the real pipeline code at the pinned SHA (no render, no model).

Runs when FOS_GLASSJAW_CHECKOUT names an unpacked bundle's glassjaw/ folder with
its .venv synced (scripts/build-bundle.sh, then `uv sync --frozen` in it):
glassjaw's own `live run` reports through the shim into FounderOS progress.
"""

import os
import subprocess
from pathlib import Path

import pytest

from fos_worker import session
from fos_worker.library import Library
from fos_worker.progress import Reporter
from fos_worker.shim import Shim

GJ = os.environ.get("FOS_GLASSJAW_CHECKOUT")


@pytest.mark.skipif(not GJ, reason="set FOS_GLASSJAW_CHECKOUT to a synced glassjaw checkout at the pinned SHA")
def test_glassjaw_live_run_reports_through_the_shim(mock, worker, tmp_path):
    token, c = worker
    gj = Path(GJ)
    claim = c.claim(mock.add_job("revise")["id"])
    lib = Library("ws", tmp_path / "library").prepare()
    (tmp_path / "work").mkdir()
    shim = Shim(c, claim, lib, Reporter(c, job_id=claim["id"], run_id=claim["run_id"]), work=tmp_path / "work")
    url = shim.start()
    env = session.env_for(shim_url=url, token=shim.token, worker_id="pinned-check", library_root=lib.root,
                          rclone_conf=lib.rclone_config(tmp_path / "rclone.conf"), ref=claim["ref"], edit_id=claim["edit_id"])
    env["GLASSJAW_DATA_DIR"] = str(tmp_path / "data")
    r = subprocess.run([str(gj / ".venv" / "bin" / "python"), "-m", "glassjaw.live", "run", "--request", str(claim["ref"]),
                        "--edit", claim["edit_id"], "--kind", "revise", "--steps", "formats", "--", "formats"],
                       cwd=gj, env=env, capture_output=True, text=True, timeout=180)
    shim.stop()
    assert r.returncode == 0, r.stderr
    assert "short-form" in r.stdout
    run = mock.runs[claim["run_id"]]
    assert run["steps"] == [("ingest", 1)] and run["events"][0]["message"] == "Starting"
    assert token not in r.stdout + r.stderr
