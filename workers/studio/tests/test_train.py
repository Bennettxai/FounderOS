"""M02-W07: the style training runner. A source over 900 s is refused; a fetched source is reported.

Links are fetched by the real yt-dlp from a local HTTP server (no internet); a stand-in yt-dlp covers a
site that states its length up front. Fetching from Instagram, YouTube and the rest is the live part."""

import functools
import http.server
import json
import os
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import pytest

import media
from fos_worker import config, train
from fos_worker.train import TrainTools

pytestmark = pytest.mark.skipif(not media.FFMPEG, reason="needs ffmpeg locally")
ROOT = Path(__file__).resolve().parents[1]
YTDLP = shutil.which("yt-dlp")
S1 = "51111111-0000-4000-8000-000000000001"
S2 = "52222222-0000-4000-8000-000000000002"


@pytest.fixture(scope="module")
def served(tmp_path_factory):
    d = tmp_path_factory.mktemp("sources")
    media.clip_single_scene(d, 12, "short.mp4")
    media.clip_single_scene(d, 901, "long.mp4", size="16x16", rate=1)  # 15 min 1 s, a few KB
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(d)))
    srv.RequestHandlerClass.log_message = lambda *_a: None
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{srv.server_address[1]}", d
    srv.shutdown()


def stub_ytdlp(tmp_path: Path, duration: float, src: Path) -> str:
    p = tmp_path / "yt-dlp"
    p.write_text(f"""#!{sys.executable}
import shutil, sys
a = sys.argv[1:]
if "--dump-single-json" in a:
    print('{{"duration": {duration}}}')
else:
    out = a[a.index("-o") + 1].replace("%(ext)s", "mp4")
    shutil.copy({str(src)!r}, out)
""")
    p.chmod(0o755)
    return str(p)


@pytest.mark.skipif(not YTDLP, reason="needs yt-dlp")
def test_a_source_over_900s_is_refused(mock, worker, served, tmp_path):
    _, c = worker
    url, _d = served
    got = train.fetch_sources(c, [{"id": S1, "kind": "link", "url": f"{url}/long.mp4"}], tmp_path / "src")
    assert got[0].state == "failed" and got[0].error == "Over 15 minutes" and got[0].duration_s == 901.0
    assert mock.source_refusals == [S1]  # Go answers 409 source_too_long
    assert [r["state"] for r in mock.style_sources] == ["fetching", "failed"]
    assert not any(u.get("purpose") == "worker_output" and u.get("name") == got[0].path.name for u in mock.uploads.values()) if got[0].path else True


def test_a_site_that_states_its_length_is_refused_before_downloading(mock, worker, served, tmp_path):
    _, c = worker
    url, d = served
    tools = TrainTools(ytdlp=stub_ytdlp(tmp_path, 1200, d / "short.mp4"))
    got = train.fetch_sources(c, [{"id": S1, "kind": "link", "url": "https://www.youtube.com/watch?v=long"}], tmp_path / "src", tools=tools)
    assert got[0].state == "failed" and got[0].path is None and got[0].duration_s == 1200
    assert mock.style_sources[-1] == {"id": S1, "state": "failed", "duration_s": 1200, "error": "Over 15 minutes"}


@pytest.mark.skipif(not YTDLP, reason="needs yt-dlp")
def test_a_fetched_source_is_reported(mock, worker, served, tmp_path):
    _, c = worker
    url, _d = served
    up_url = mock.sign(mock.put_media((served[1] / "short.mp4").read_bytes(), "ref.mp4"))
    got = train.fetch_sources(c, [{"id": S1, "kind": "link", "url": f"{url}/short.mp4"},
                                  {"id": S2, "kind": "upload", "file_url": up_url, "name": "ref.mp4"}], tmp_path / "src")
    assert [g.state for g in got] == ["fetched", "fetched"]
    assert all(abs(g.duration_s - 12) < 0.2 and g.path.is_file() for g in got)
    link = [r for r in mock.style_sources if r["id"] == S1]
    assert [r["state"] for r in link] == ["fetching", "fetched"] and abs(link[-1]["duration_s"] - 12) < 0.2
    assert mock.uploads[link[-1]["upload_id"]]["state"] == "complete"  # what yt-dlp fetched is kept in storage
    upload = [r for r in mock.style_sources if r["id"] == S2]
    assert upload[-1]["state"] == "fetched" and "upload_id" not in upload[-1]


def test_no_ytdlp_is_not_configured(mock, worker, tmp_path):
    _, c = worker
    got = train.fetch_sources(c, [{"id": S1, "kind": "link", "url": "https://youtu.be/x"}], tmp_path, tools=TrainTools(ytdlp=None))
    assert got[0].state == "failed" and got[0].error == "Not configured: yt-dlp isn't installed on this worker"


def test_gate_report_and_claim_checks():
    f = [train.Fetched(S1, "fetched", None, 12.0), train.Fetched(S2, "failed", None, 901.0, "Over 15 minutes")]
    g = train.gate_report(f, 1, 30.0)
    assert g["fetched"] == 1 and g["refused"] == 1 and g["total_s"] == 12.0 and g["demo_version"] == 1
    assert train.check_claim({"style": {"id": "x"}}) == "FounderOS sent no training sources with this job."
    assert train.check_claim({"style": None, "sources": [1]}) == "FounderOS sent no style with this training job."


def test_training_job_through_run_with_a_stub_claude(mock, worker, served, tmp_path):
    """The whole skill_train job on the real path: sources fetched, one Claude Code session (a stand-in that
    registers the demo version through the shim), then the demo posted for review."""
    token, c = worker
    config.write_private(Path(os.environ["FOS_WORKER_CONFIG"]), {"api_url": mock.url, "token": token})
    bundle = Path(os.environ["FOS_WORKER_BUNDLE"])
    (bundle / "glassjaw" / "glassjaw").mkdir(parents=True)
    (bundle / "glassjaw" / "glassjaw" / "live.py").write_text("")
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "claude").write_text(f"""#!{sys.executable}
import json, os, re, shutil, sys, urllib.request
brief = sys.argv[2]
assert "--dangerously-skip-permissions" not in sys.argv
src = re.search(r"^- (/.+?\\.mp4) \\(", brief, re.M).group(1)
root = os.environ["GLADOS_MEDIA_ROOT"]
shutil.copy(src, os.path.join(root, "04 Finals", "demo.mp4"))
r = urllib.request.Request(os.environ["GLADOS_URL"] + "/api/webhooks/glassjaw/versions", method="POST",
    data=json.dumps({{"editId": "x", "number": 1, "videoPath": "04 Finals/demo.mp4"}}).encode(),
    headers={{"authorization": "Bearer " + os.environ["GLASSJAW_WORKER_TOKEN"], "content-type": "application/json"}})
urllib.request.urlopen(r)
print("demo registered")
""")
    (bin_dir / "claude").chmod(0o755)
    _url, d = served
    style = "5a000000-0000-4000-8000-0000000000aa"
    edit = "ed000000-0000-4000-8000-0000000000ed"
    sources = [{"id": S1, "kind": "link", "url": "https://www.instagram.com/reel/abc"}, {"id": S2, "kind": "link", "url": "https://youtu.be/long"}]
    job = mock.add_job("skill_train", edit_id=edit, style={"id": style, "name": "Night walk", "notes": "Slow zooms", "graded": None},
                       sources=sources, style_version=1, ask="Night city walks with slow zooms")
    claim = c.claim(job["id"])
    jd = config.state_dir() / "jobs" / claim["id"]
    jd.mkdir(parents=True)
    (jd / "claim.json").write_text(json.dumps({"job": claim}))
    # A stand-in yt-dlp: the Instagram link is 12 s, the YouTube one 20 min.
    stub = bin_dir / "yt-dlp"
    stub.write_text(f"""#!{sys.executable}
import shutil, sys
a = sys.argv[1:]
url = a[-1]
if "--dump-single-json" in a:
    print('{{"duration": ' + ("1200" if "youtu" in url else "12") + '}}')
else:
    shutil.copy({str(d / 'short.mp4')!r}, a[a.index("-o") + 1].replace("%(ext)s", "mp4"))
""")
    stub.chmod(0o755)
    p = subprocess.run([sys.executable, "-m", "fos_worker", "run", "--job", claim["id"]], cwd=ROOT, capture_output=True, text=True,
                       env={**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}"}, timeout=300)
    res = json.loads((jd / "result.json").read_text())
    assert p.returncode == 0 and res["status"] == "done", p.stdout + p.stderr + json.dumps(res)
    assert mock.versions[-1]["edit_id"] == edit and mock.versions[-1]["number"] == 1
    demo = mock.demos[-1]
    assert demo["style_id"] == style and demo["edit_id"] == edit and demo["version"] == 1
    assert demo["gate_report"]["fetched"] == 1 and demo["gate_report"]["refused"] == 1 and demo["gate_report"]["demo_version"] == 1
    assert mock.source_refusals == [S2]
    assert [s[0] for s in mock.runs[claim["run_id"]]["steps"]] == ["fetch sources", "demo edit", "register"]


def test_training_without_sources_in_the_claim_fails_honestly(mock, worker, tmp_path):
    token, c = worker
    config.write_private(Path(os.environ["FOS_WORKER_CONFIG"]), {"api_url": mock.url, "token": token})
    claim = c.claim(mock.add_job("skill_train", edit_id=None, style={"id": "x", "name": "s", "notes": "", "graded": None})["id"])
    jd = config.state_dir() / "jobs" / claim["id"]
    jd.mkdir(parents=True)
    (jd / "claim.json").write_text(json.dumps({"job": claim}))
    p = subprocess.run([sys.executable, "-m", "fos_worker", "run", "--job", claim["id"]], cwd=ROOT, capture_output=True, text=True, timeout=120)
    assert p.returncode == 1
    assert json.loads((jd / "result.json").read_text())["reason"] == "FounderOS sent no training sources with this job."
