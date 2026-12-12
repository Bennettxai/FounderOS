"""M02-W01: the protocol client against the recorded-contract mock."""

import hashlib
import re
from pathlib import Path

import pytest

from fos_worker import config
from fos_worker.protocol import CHUNK_BYTES, Client, ProtocolError

REPO = Path(__file__).resolve().parents[3]
CONTRACT = REPO / "docs" / "founderos" / "openapi" / "studio.yaml"


def contract_routes() -> set[tuple[str, str]]:
    """(METHOD, path) for every /api/v1/fos-worker/studio route in the generated contract."""
    out, path = set(), None
    for line in CONTRACT.read_text().splitlines():
        m = re.match(r"^    (/api/v1/fos-worker/studio\S*):\s*$", line)
        if m:
            path = m.group(1)
            continue
        if re.match(r"^    /", line):
            path = None
        m = re.match(r"^        (get|post|put|patch|delete):\s*$", line)
        if m and path:
            out.add((m.group(1).upper(), path))
    return out


def as_template(path: str) -> str:
    path = path.split("?")[0]
    path = re.sub(r"/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=/|$)", "/{id}", path)
    path = re.sub(r"/parts/\d+", "/parts/{n}", path)
    path = path.replace("/footage/{id}/", "/footage/{clip_id}/")
    return path


def test_every_client_route_is_in_the_contract(mock, worker):
    token, c = worker
    job = mock.add_job("revise", notes=[{"id": "11111111-1111-1111-1111-111111111111", "at_ms": None, "body": "tighten"}])
    c.poll()
    c.own_jobs("running")
    got = c.claim(job["id"])
    c.set_status_line(job["id"], "Restoring files")
    c.progress({"job_id": job["id"], "phase": "ingest", "phase_index": 1, "phase_count": 10})
    c.run(got["run_id"])
    c.join_run("terminal run", "rerender", edit_id=job["edit_id"])
    c.revision(job["notes"][0]["id"], "fixing")
    c.edit_patch(job["edit_id"], progress=0.5)
    up = c.upload(b"x" * 10, "v1.mp4", "video/mp4")
    c.version(job["edit_id"], 1, up, 1.0, job_id=job["id"])
    c.inputs(job["id"])
    c.request_grade(job["id"], ask="job J1")
    c.job_status(job["id"])
    c.footage_index("22222222-2222-2222-2222-222222222222", {"probe": {}, "shots": []})
    c.skills_sync([])
    c.finish(job["id"], "done")
    routes = contract_routes()
    assert len(routes) >= 20, routes
    called = {(m, as_template(p)) for m, p, _b, _a in mock.calls if p.startswith("/api/v1/fos-worker/studio")}
    missing = called - routes
    assert not missing, f"the client calls routes the contract doesn't have: {missing}"


def test_bearer_token_on_every_call_and_never_in_errors(mock, worker):
    token, c = worker
    with pytest.raises(ProtocolError) as e:
        c.claim("33333333-3333-3333-3333-333333333333")
    assert e.value.status == 404
    assert token not in str(e.value) and token not in repr(c)
    assert all(a == "Bearer " + token for m, p, _b, a in mock.calls if not p.startswith("/api/v1/fos/media"))
    cfg = config.Config(api_url="http://x", token=token)
    assert token not in repr(cfg) and token[-4:] in repr(cfg)


def test_default_timeout_is_30s():
    assert Client("http://127.0.0.1:1", "fosw_x").timeout == 30.0


def test_retries_5xx_and_429_with_backoff(mock, worker):
    token, _ = worker
    waits = []
    c = Client(mock.url, token, backoff=0.25, sleep=waits.append)
    mock.fail_next["GET /api/v1/fos-worker/studio/jobs"] = [503, 429, 502]
    assert c.poll()["poll_every_s"] == 10
    assert waits == [0.25, 0.5, 1.0]


def test_gives_up_after_retries(mock, worker):
    token, _ = worker
    c = Client(mock.url, token, retries=2, backoff=0.001, sleep=lambda _s: None)
    mock.fail_next["GET /api/v1/fos-worker/studio/jobs"] = [503, 503, 503, 503]
    with pytest.raises(ProtocolError) as e:
        c.poll()
    assert e.value.status == 503


def test_network_error_is_retried_then_raised():
    waits = []
    c = Client("http://127.0.0.1:9", "fosw_x", retries=2, backoff=0.01, sleep=waits.append, timeout=1)
    with pytest.raises(ProtocolError) as e:
        c.poll()
    assert e.value.code == "network" and len(waits) == 2


def test_progress_429_is_dropped_not_retried(mock, worker):
    token, c = worker
    job = mock.add_job()
    run = c.claim(job["id"])["run_id"]
    ev = {"run_id": run, "phase": "ingest", "phase_index": 1, "phase_count": 10, "unit": "steps", "done": 1}
    assert c.progress(ev) is True
    before = len(mock.calls)
    assert c.progress({**ev, "done": 2}) is False  # same step within 0.5 s: Go drops it
    assert len(mock.calls) == before + 1  # one call, no retry
    assert c.progress({**ev, "phase": "transcribe", "phase_index": 2}) is True  # a step change always passes


def test_upload_uses_50mb_parts(mock, worker, tmp_path):
    token, c = worker
    big = tmp_path / "render.mp4"
    with open(big, "wb") as fh:  # sparse: 110 MB without the disk cost
        fh.truncate(110 * 1024 * 1024)
    uid = c.upload(big, "render.mp4", "video/mp4")
    u = mock.uploads[uid]
    assert u["state"] == "complete"
    assert u["part_sizes"] == [CHUNK_BYTES, CHUNK_BYTES, 110 * 1024 * 1024 - 2 * CHUNK_BYTES]
    complete = [b for m, p, b, _a in mock.calls if p.endswith(f"{uid}/complete")][0]
    assert complete["sha256"] == hashlib.sha256(big.read_bytes()).hexdigest()


def test_finish_is_idempotent_and_reason_capped(mock, worker):
    token, c = worker
    job = mock.add_job()
    c.claim(job["id"])
    c.finish(job["id"], "failed", "x" * 500, claude_session_s=12.345)
    body = mock.finishes[-1][1]
    assert len(body["reason"]) == 300 and body["usage"] == {"claude_session_s": 12.3}
    assert c.finish(job["id"], "failed", "again")["status"] == "failed"  # same status: 200
    with pytest.raises(ProtocolError) as e:
        c.finish(job["id"], "done")
    assert e.value.code == "job_closed"


def test_bundle_follows_302_without_the_token(mock, worker, tmp_path):
    token, c = worker
    mock.bundle_bytes = b"bundle-bytes"
    out = c.bundle(tmp_path / "b.tgz")
    assert out.read_bytes() == b"bundle-bytes"
    media = [a for m, p, _b, a in mock.calls if p.startswith("/api/v1/fos/media/")]
    assert media == [None]


def test_bundle_not_configured_is_503(mock, worker, tmp_path):
    _, c = worker
    with pytest.raises(ProtocolError) as e:
        c.bundle(tmp_path / "b.tgz")
    assert e.value.status == 503 and e.value.code == "not_configured"


def test_download_checks_sha256(mock, worker, tmp_path):
    _, c = worker
    url = mock.sign(mock.put_media(b"footage", "a.mov"))
    c.download(url, tmp_path / "a.mov", hashlib.sha256(b"footage").hexdigest())
    with pytest.raises(ProtocolError) as e:
        c.download(url, tmp_path / "b.mov", "0" * 64)
    assert e.value.code == "sha256_mismatch" and not (tmp_path / "b.mov").exists()


def test_config_refuses_world_readable_and_parses_workspace(tmp_path):
    p = tmp_path / "worker.json"
    tok = "fosw_" + "ab" * 16 + "_" + "Q" * 43
    p.write_text('{"api_url": "http://127.0.0.1:8801/", "token": "%s"}' % tok)
    p.chmod(0o644)
    with pytest.raises(config.ConfigError):
        config.load(p)
    p.chmod(0o600)
    cfg = config.load(p)
    assert cfg.api_url == "http://127.0.0.1:8801"
    assert cfg.workspace == "abababab-abab-abab-abab-abababababab"
