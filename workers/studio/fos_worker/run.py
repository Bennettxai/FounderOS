"""`fos-worker run --job <id>`: one claimed job (spec/modules/M02-studio.md 6.17).

The Go watcher claims the job, writes the ClaimPayload to
<state>/jobs/<id>/claim.json and starts this as its own process group. This
runs the job and writes result.json {status, reason?, claude_session_s?}; the
watcher sends the finish (and re-sends it until Go has it).

A real edit: footage in from signed URLs, the shim up on loopback, the brief,
then one Claude Code session in the pipeline checkout at the pinned SHA. The
fake (FOS_WORKER_FAKE or worker.json "fake") walks every phase instead.
SIGTERM (a cancel from the poll) stops the session and ends `cancelled`.
"""

from __future__ import annotations

import json
import shutil
import signal
import sys
import threading
from pathlib import Path
from typing import Callable

from fos_worker import brief, config, doctor, handoff, indexer, session, skills
from fos_worker import train as training
from fos_worker.fake import FakeJob, Offline, Result
from fos_worker.library import Library
from fos_worker.progress import Reporter
from fos_worker.protocol import Client, ProtocolError
from fos_worker.shim import Shim, phases_for

EXIT = {"done": 0, "failed": 1, "cancelled": 130}
EDIT_KINDS = ("start_edit", "revise", "rerender", "smoke")
TRAIN_KINDS = ("skill_train", "skill_revise")


def job_dir(job_id: str) -> Path:
    return config.state_dir() / "jobs" / job_id


def load_claim(job_id: str) -> dict:
    raw = json.loads((job_dir(job_id) / "claim.json").read_text())
    job = raw.get("job", raw)
    if str(job.get("id")) != job_id:
        raise ValueError(f"claim.json is for {job.get('id')}, not {job_id}")
    return job


def write_result(job_id: str, res: Result) -> None:
    config.write_private(job_dir(job_id) / "result.json", res.as_dict())


class Adapter:
    """The real path: glassjaw at the pinned SHA, driven by one Claude Code session."""

    def __init__(self, client: Client, cfg: config.Config, job: dict, work: Path, cancelled: threading.Event,
                 log: Callable[[str], None] = print):
        self.client, self.cfg, self.job, self.work, self.cancelled, self.log = client, cfg, job, work, cancelled, log
        self.session: session.Session | None = None

    def cancel(self) -> None:
        self.cancelled.set()
        if self.session:
            self.session.cancel()

    def run(self) -> Result:
        kind = self.job.get("kind")
        if kind == "footage_index":
            return self.index()
        if kind in TRAIN_KINDS:
            return self.train()
        if kind not in EDIT_KINDS + ("grade",):
            return Result("failed", f"This worker doesn't run {kind} jobs.")
        return self.edit()

    # ---------- shared ----------
    def _ready(self) -> tuple[Path, str] | Result:
        checkout = doctor.bundle_dir() / "glassjaw"
        if not (checkout / "glassjaw" / "live.py").is_file():
            return Result("failed", "The render pipeline isn't installed on this worker yet. It installs between jobs.")
        why = skills.check(self.job.get("skills") or [], checkout / "skills")
        if why:
            return Result("failed", why)
        claude = shutil.which("claude")
        if not claude:
            return Result("failed", "Claude Code isn't installed on this worker.")
        return checkout, claude

    def _session(self, checkout: Path, claude: str, lib: Library, rep: Reporter, make_brief) -> tuple[session.Outcome, Shim]:
        j = self.job
        shim = Shim(self.client, j, lib, rep, work=self.work, log=self.log)
        url = shim.start()
        try:
            text = make_brief(url, shim.token)
            env = session.env_for(shim_url=url, token=shim.token, worker_id=self.cfg.workspace[:8] + "-" + config.token_hint(self.cfg.token)[-4:],
                                  library_root=lib.root, rclone_conf=lib.rclone_config(self.work / "rclone.conf"),
                                  ref=j.get("ref"), edit_id=j.get("edit_id"))
            self.session = session.Session(session.command(text, claude), checkout, env, self.work / "session.log")
            out = self.session.run()
        finally:
            shim.stop()
        return out, shim

    def _ended(self, out: session.Outcome) -> Result | None:
        usage = round(out.seconds, 1)
        if self.cancelled.is_set() or out.cancelled:
            return Result("cancelled", "stopped by a cancel", usage)
        if out.code != 0:
            return Result("failed", (out.last_line or f"the edit session exited with code {out.code}")[:300], usage)
        return None

    # ---------- footage_index (6.7) ----------
    def index(self) -> Result:
        rep = Reporter(self.client, job_id=self.job["id"], run_id=self.job.get("run_id"), phases=indexer.PHASES)
        try:
            o = indexer.index(self.client, self.job, self.work / "index", rep=rep, cancelled=self.cancelled.is_set, log=self.log)
        except InterruptedError:
            return Result("cancelled", "stopped by a cancel")
        except indexer.IndexError_ as e:
            return Result("failed", str(e)[:300])
        finally:
            rep.flush()
        self.log(f"[fos-worker] indexed {o.clip_id}: {o.shots} shots, {o.transcript_segments} transcript lines"
                 + (f" (transcript skipped: {o.transcript_skipped})" if o.transcript_skipped else ""))
        return Result("done")

    # ---------- skill_train, skill_revise (6.8) ----------
    def train(self) -> Result:
        j = self.job
        why = training.check_claim(j)
        if why:
            return Result("failed", why)
        if not j.get("edit_id"):
            return Result("failed", "FounderOS gave this training job no demo edit to render into.")
        ready = self._ready()
        if isinstance(ready, Result):
            return ready
        checkout, claude = ready
        lib = Library(self.cfg.workspace).prepare()
        rep = Reporter(self.client, job_id=j["id"], run_id=j.get("run_id"), phases=training.PHASES)
        rep.step("fetch sources", f"Fetching {len(j['sources'])} sources")
        try:
            fetched = training.fetch_sources(self.client, j["sources"], training.sources_dir(lib, j), rep=rep, cancelled=self.cancelled.is_set)
        except InterruptedError:
            return Result("cancelled", "stopped by a cancel")
        ok = [f for f in fetched if f.state == "fetched"]
        if not ok:
            first = next((f.error for f in fetched if f.error), "no source could be fetched")
            return Result("failed", f"No source could be fetched: {first}"[:300])
        rep.step("demo edit", "Rendering the demo edit")
        out, shim = self._session(checkout, claude, lib, rep,
                                  lambda url, tok: training.brief(j, fetched, shim_url=url, token=tok, library_root=str(lib.root)))
        ended = self._ended(out)
        if ended:
            return ended
        usage = round(out.seconds, 1)
        if not shim.versions:
            return Result("failed", "The training session ended without a demo version.", usage)
        rep.step("register", "Sending the demo for review")
        try:
            self.client.style_demo(j["style"]["id"], int(j.get("style_version") or 1), j["edit_id"],
                                   training.gate_report(fetched, shim.versions[-1], usage))
        except ProtocolError as e:
            return Result("failed", f"FounderOS refused the demo: {e.message or e.code}"[:300], usage)
        return Result("done", None, usage)

    # ---------- edits and grades ----------
    def edit(self) -> Result:
        j, kind = self.job, self.job.get("kind")
        ready = self._ready()
        if isinstance(ready, Result):
            return ready
        checkout, claude = ready
        lib = Library(self.cfg.workspace).prepare()
        rep = Reporter(self.client, job_id=j["id"], run_id=j.get("run_id"), phases=phases_for(kind))
        rep.step(rep.phases[0], "Fetching the footage")
        inputs = j.get("inputs") or []
        if any(not i.get("url") for i in inputs):
            inputs = self.client.inputs(j["id"]).get("inputs") or inputs
        lib.fetch_inputs(self.client, inputs, on_file=lambda n, t, _p: rep.update("steps", n, t))
        if kind == "grade":
            name = handoff.job_name_from_ask(j.get("ask"), str(j.get("parent_id") or j["id"]))
            handoff.fetch_job(self.client, lib, j.get("handoff") or {}, name, self.work)
        if self.cancelled.is_set():
            return Result("cancelled", "stopped by a cancel")
        can_grade = "grade" in doctor.wanted_caps(doctor.Probe(), self.cfg.caps)
        out, shim = self._session(checkout, claude, lib, rep, lambda url, tok: brief.build(
            j, shim_url=url, token=tok, library_root=str(lib.root), can_grade=can_grade))
        ended = self._ended(out)
        if ended:
            return ended
        usage = round(out.seconds, 1)
        if shim.finished:
            return Result(shim.finished[0], shim.finished[1], usage)
        if kind == "grade":
            try:
                shim.push_graded()
            except (handoff.HandoffError, ProtocolError) as e:
                return Result("failed", f"graded.tgz didn't go back: {e}"[:300], usage)
            return Result("done", None, usage)
        if kind in ("start_edit", "rerender") and not shim.versions:
            return Result("failed", "The edit session ended without registering a version.", usage)
        if kind == "revise" and not shim.versions:
            notes = j.get("notes") or []
            if not notes or any(shim.marked.get(str(n["id"])) != "cant_do" for n in notes):
                return Result("failed", "The revision ended without registering a version.", usage)
        return Result("done", None, usage)


def main(job_id: str, log: Callable[[str], None] = print) -> int:
    cfg = config.load()
    client = Client(cfg.api_url, cfg.token, log=lambda m: log(f"[fos-worker] {m}"))
    job = load_claim(job_id)
    work = job_dir(job_id) / "work"
    work.mkdir(parents=True, exist_ok=True)
    cancelled = threading.Event()
    runner: Adapter | None = None

    def on_term(_sig, _frame):
        cancelled.set()
        if runner:
            runner.cancel()

    signal.signal(signal.SIGTERM, on_term)
    signal.signal(signal.SIGINT, on_term)
    try:
        if cfg.fake and job.get("kind") not in cfg.real_kinds:
            fj = FakeJob(client, job, cfg.fake, cancelled=cancelled.is_set, work=work, log=log)
            try:
                res = fj.run()
            except Offline:
                log("[fos-worker] offline_mid_job: going quiet until stopped")
                cancelled.wait()
                res = Result("cancelled", "stopped while offline")
        else:
            runner = Adapter(client, cfg, job, work, cancelled, log)
            res = runner.run()
    except Exception as e:  # the job failed; say why in one line, the watcher finishes it
        res = Result("failed", f"{type(e).__name__}: {e}"[:300])
    write_result(job_id, res)
    log(f"[fos-worker] {job.get('kind')} {job_id}: {res.status}" + (f" ({res.reason})" if res.reason else ""))
    return EXIT.get(res.status, 1)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
