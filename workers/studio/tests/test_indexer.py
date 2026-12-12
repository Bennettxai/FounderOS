"""M02-W06: the footage indexer on a 12 s fixture: shots <= 20 s, 3 keyframes each, one sheet; a photo gives
one 480 px thumb; a transcript when whisper is present, else skipped with a reason. Needs ffmpeg locally."""

import hashlib
import re
from pathlib import Path

import pytest

import media
from fos_worker import indexer

pytestmark = pytest.mark.skipif(not media.FFMPEG, reason="needs ffmpeg locally")
ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def clips(tmp_path_factory):
    d = tmp_path_factory.mktemp("media")
    return {"12s": media.clip_12s(d), "25s": media.clip_single_scene(d, 25), "photo": media.photo(d)}


def job_for(mock, worker, path: Path, kind="footage_index"):
    _, c = worker
    url = mock.sign(mock.put_media(path.read_bytes(), path.name))
    sha = hashlib.sha256(path.read_bytes()).hexdigest()
    j = mock.add_job(kind, edit_id=None, inputs=[{"clip_id": "cccccccc-0000-4000-8000-000000000001", "filename": path.name,
                                                 "sha256": sha, "size_bytes": path.stat().st_size, "shoot_id": None, "url": url}])
    return c, c.claim(j["id"])


def upload_bytes(mock, uid):
    return mock.media[mock.uploads[uid]["key"]]


def fast_tools(**kw):
    t = indexer.Tools(**kw)
    base = Path("~/.cache/whisper-cpp/ggml-base.bin").expanduser()  # the small model keeps the test quick
    if "model" not in kw and base.is_file() and t.model:
        t.model = str(base)
    return t


def test_12s_fixture(mock, worker, clips, tmp_path):
    c, job = job_for(mock, worker, clips["12s"])
    o = indexer.index(c, job, tmp_path / "w", tools=fast_tools())
    ix = mock.index[-1]
    assert ix["clip_id"] == job["inputs"][0]["clip_id"]
    p = ix["probe"]
    assert abs(p["duration_ms"] - 12000) <= 100 and (p["width"], p["height"]) == (640, 360) and p["fps"] == 30.0
    assert p["vcodec"] == "h264" and p["has_audio"] is True
    assert p["camera"] == "Sony FX3" and p["captured_at"] == "2026-11-19T21:04:00Z"
    assert p["sha256"] == hashlib.sha256(clips["12s"].read_bytes()).hexdigest()
    # three scenes, cut at about 4 s and 8 s
    shots = ix["shots"]
    assert len(shots) == 3 and o.detector == "pyscenedetect"
    assert [round(s["t_in_ms"] / 1000) for s in shots] == [0, 4, 8]
    assert all(0 < s["t_out_ms"] - s["t_in_ms"] <= 20000 for s in shots)
    for s in shots:
        assert len(s["keyframe_upload_ids"]) == 3
        for uid in s["keyframe_upload_ids"]:
            f = tmp_path / "k.jpg"
            f.write_bytes(upload_bytes(mock, uid))
            assert max(media.size_of(f)) == 480
    # one 3x3 contact sheet for three shots
    assert len(ix["sheet_upload_ids"]) == 1
    f = tmp_path / "sheet.jpg"
    f.write_bytes(upload_bytes(mock, ix["sheet_upload_ids"][0]))
    assert media.size_of(f) == (960, 540)
    # the transcript, when whisper is on this machine
    if o.transcript_skipped is None:
        assert ix["transcript"] and all(0 <= t["t_in_ms"] < t["t_out_ms"] <= 12500 for t in ix["transcript"])
        if media.SAY:
            words = " ".join(t["text"] for t in ix["transcript"]).lower()
            assert "austin" in words or "night" in words, words
    else:
        assert ix["transcript"] == [] and o.transcript_skipped.startswith("Not configured")


def test_transcript_skipped_with_a_reason_without_whisper(mock, worker, clips, tmp_path):
    c, job = job_for(mock, worker, clips["12s"])
    o = indexer.index(c, job, tmp_path / "w", tools=indexer.Tools(whisper=None))
    assert o.transcript_skipped == "Not configured: whisper-cli isn't installed on this worker"
    assert mock.index[-1]["transcript"] == [] and len(mock.index[-1]["shots"]) == 3
    assert mock.status_lines[-1] == (job["id"], "Transcript skipped: Not configured: whisper-cli isn't installed on this worker")
    o2 = indexer.index(c, job, tmp_path / "w2", tools=indexer.Tools(whisper="/usr/bin/true", model=None))
    assert o2.transcript_skipped == "Not configured: no whisper.cpp model on this worker (set GLASSJAW_WHISPER_MODEL)"


def test_a_long_single_scene_is_split_under_20s(mock, worker, clips, tmp_path):
    c, job = job_for(mock, worker, clips["25s"])
    o = indexer.index(c, job, tmp_path / "w", tools=fast_tools())
    shots = mock.index[-1]["shots"]
    assert [(s["t_in_ms"], s["t_out_ms"]) for s in shots] == [(0, 12500), (12500, 25000)]
    assert o.transcript_skipped == "the clip has no audio"


def test_a_photo_gives_one_480px_thumb(mock, worker, clips, tmp_path):
    c, job = job_for(mock, worker, clips["photo"])
    o = indexer.index(c, job, tmp_path / "w", tools=fast_tools())
    ix = mock.index[-1]
    assert o.photo and "shots" not in ix and ix["probe"]["width"] == 1920
    f = tmp_path / "t.jpg"
    f.write_bytes(upload_bytes(mock, ix["photo"]["thumb_upload_id"]))
    assert media.size_of(f) == (480, 270)


def test_ffmpeg_scdet_fallback(mock, worker, clips, tmp_path, monkeypatch):
    import builtins

    real = builtins.__import__

    def no_scenedetect(name, *a, **kw):
        if name.startswith("scenedetect"):
            raise ImportError(name)
        return real(name, *a, **kw)

    monkeypatch.setattr(builtins, "__import__", no_scenedetect)
    p = indexer.probe(clips["12s"], indexer.Tools())
    cuts, how = indexer.detect_cuts(clips["12s"], p, indexer.Tools())
    assert how == "ffmpeg-scdet" and [round(c / 1000) for c in cuts] == [4, 8]


@pytest.mark.parametrize("cuts,dur,want", [
    ([], 12000, [(0, 12000)]),
    ([4000, 8000], 12000, [(0, 4000), (4000, 8000), (8000, 12000)]),
    ([4000, 4300, 8000], 12000, [(0, 4300), (4300, 8000), (8000, 12000)]),  # a 0.3 s shot merges back
    ([200, 6000], 12000, [(0, 6000), (6000, 12000)]),  # a short first shot merges forward
    ([], 45000, [(0, 15000), (15000, 30000), (30000, 45000)]),
    ([10000], 50500, [(0, 10000), (10000, 23500), (23500, 37000), (37000, 50500)]),
    ([0, -5, 99999], 3000, [(0, 3000)]),
])
def test_normalize(cuts, dur, want):
    got = indexer.normalize(cuts, dur)
    assert got == want
    assert all(b - a <= 20000 for a, b in got) and got[0][0] == 0 and got[-1][1] == dur


def test_no_face_code():
    for f in (ROOT / "fos_worker").glob("*.py"):
        src = f.read_text()
        assert not re.search(r"^\s*(import|from)\s+\S*(face|dlib|mediapipe)", src, re.M | re.I), f
        assert "CascadeClassifier" not in src and "face_recognition" not in src, f
