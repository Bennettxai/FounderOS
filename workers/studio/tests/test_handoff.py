"""M02-W05: the grade handoff with two fake workers. job.tgz goes up, graded.tgz goes down, the parent resumes."""

import tarfile
import threading

import pytest

from fos_worker import handoff
from fos_worker.fake import FakeJob
from fos_worker.protocol import Client


def test_two_fake_workers_hand_the_grade_over(mock, tmp_path):
    cloud_tok = mock.worker("Studio Editor 1", caps=("edit", "render"))
    mac_tok = mock.worker("Edit bay Mac", caps=("edit", "render", "grade"))
    cloud = Client(mock.url, cloud_tok, backoff=0.001, sleep=lambda _s: None)
    mac = Client(mock.url, mac_tok, backoff=0.001, sleep=lambda _s: None)
    parent = mock.add_job("start_edit", worker_token=cloud_tok)
    pclaim = cloud.claim(parent["id"])
    result = {}

    def run_parent():
        result["parent"] = FakeJob(cloud, pclaim, "grade_cloud", tick=0.01, work=tmp_path / "cloud").run()

    t = threading.Thread(target=run_parent)
    t.start()
    grade = None
    for _ in range(500):  # the Mac polls until the grade job is offered
        offer = [j for j in mac.poll()["jobs"] if j["kind"] == "grade"]
        if offer:
            grade = offer[0]
            break
        threading.Event().wait(0.01)
    assert grade, "the cloud worker never asked for a grade"
    assert mock.jobs[parent["id"]]["hold"] == "grade" and mock.jobs[parent["id"]]["status"] == "running"
    gclaim = mac.claim(grade["id"])
    assert gclaim["handoff"]["job_url"] and gclaim["handoff"]["graded_put_upload_id"]
    res = FakeJob(mac, gclaim, "grade_mac", tick=0.01, work=tmp_path / "mac").run()
    assert res.status == "done"
    mac.finish(gclaim["id"], "done")
    t.join(30)
    assert result["parent"].status == "done", result["parent"]
    # job.tgz went up from the cloud worker, the Mac unpacked it
    job_tgz = mock.uploads[mock.jobs[grade["id"]]["job_upload_id"]]
    assert job_tgz["owner"] == mock.workers[cloud_tok]["id"] and job_tgz["state"] == "complete"
    assert any((tmp_path / "mac").rglob("job.json"))
    # graded.tgz went up from the Mac and down to the cloud worker
    graded = mock.uploads[mock.jobs[grade["id"]]["graded_upload_id"]]
    assert graded["owner"] == mock.workers[mac_tok]["id"] and graded["state"] == "complete"
    assert any((tmp_path / "cloud").rglob("graded/clip-graded.mp4"))
    # and the parent resumed through to its version
    assert mock.jobs[parent["id"]]["hold"] is None
    assert [v["edit_id"] for v in mock.versions] == [parent["edit_id"]]
    assert ("conform", 6) in mock.runs[pclaim["run_id"]]["steps"]


def test_parent_fails_when_the_grade_fails(mock, tmp_path):
    cloud_tok = mock.worker("Studio Editor 1", caps=("edit", "render"))
    mac_tok = mock.worker("Edit bay Mac", caps=("grade",))
    cloud = Client(mock.url, cloud_tok, backoff=0.001, sleep=lambda _s: None)
    mac = Client(mock.url, mac_tok, backoff=0.001, sleep=lambda _s: None)
    parent = mock.add_job("start_edit", worker_token=cloud_tok)
    pclaim = cloud.claim(parent["id"])
    out = {}
    t = threading.Thread(target=lambda: out.setdefault("r", FakeJob(cloud, pclaim, "grade_cloud", tick=0.01, work=tmp_path / "c").run()))
    t.start()
    for _ in range(500):
        offer = [j for j in mac.poll()["jobs"] if j["kind"] == "grade"]
        if offer:
            break
        threading.Event().wait(0.01)
    g = mac.claim(offer[0]["id"])
    mac.finish(g["id"], "failed", "Resolve crashed")
    t.join(30)
    assert out["r"].status == "failed" and out["r"].reason == "the grade failed: Resolve crashed"


def test_wait_grade_gives_up_after_6h():
    class C:
        def job_status(self, _id):
            return {"status": "queued"}

    t = [0.0]
    with pytest.raises(handoff.HandoffError, match="gave up waiting for the grade after 6 h"):
        handoff.wait_grade(C(), "g", poll_s=3600, sleep=lambda s: t.__setitem__(0, t[0] + s), clock=lambda: t[0])


def test_unpack_refuses_escapes_and_links(tmp_path):
    bad = tmp_path / "bad.tgz"
    (tmp_path / "x").write_text("x")
    with tarfile.open(bad, "w:gz") as tar:
        tar.add(tmp_path / "x", arcname="../../evil")
    with pytest.raises(handoff.HandoffError, match="outside"):
        handoff.unpack(bad, tmp_path / "dest")
    link = tmp_path / "link.tgz"
    with tarfile.open(link, "w:gz") as tar:
        info = tarfile.TarInfo("l")
        info.type = tarfile.SYMTYPE
        info.linkname = "/etc/passwd"
        tar.addfile(info)
    with pytest.raises(handoff.HandoffError, match="link"):
        handoff.unpack(link, tmp_path / "dest2")


def test_pack_excludes_renders_and_graded(tmp_path):
    src = tmp_path / "job"
    for p in ("edl.json", "renders/a.mov", "graded/b.mov", "proxies/c.mp4"):
        (src / p).parent.mkdir(parents=True, exist_ok=True)
        (src / p).write_text(p)
    names = tarfile.open(handoff.pack(src, tmp_path / "job.tgz", exclude=("renders", "graded"))).getnames()
    assert sorted(names) == ["edl.json", "proxies", "proxies/c.mp4"]
