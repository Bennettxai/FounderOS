"""Progress at most 2 a second per run; step changes always sent (6.5)."""

from fos_worker.progress import PHASES, Reporter
from fos_worker.protocol import ProtocolError


class FakeClient:
    def __init__(self, answers=None):
        self.events, self.answers = [], list(answers or [])

    def progress(self, ev):
        self.events.append(ev)
        a = self.answers.pop(0) if self.answers else True
        if isinstance(a, Exception):
            raise a
        return a


class Clock:
    def __init__(self):
        self.t = 100.0

    def __call__(self):
        return self.t


def test_steps_always_go_numbers_twice_a_second():
    c, clock = FakeClient(), Clock()
    r = Reporter(c, run_id="r1", clock=clock)
    r.step("ingest")
    r.update("frames", 1, 1260)  # same instant as the step: waits
    r.update("frames", 2, 1260)  # replaces the waiting one
    assert [e.get("done") for e in c.events] == [None]
    r.step("transcribe")  # a step change goes at once and drops the stale number
    assert c.events[-1]["phase"] == "transcribe" and c.events[-1]["phase_index"] == 2
    clock.t += 0.2
    r.update("seconds", 5, 60)
    clock.t += 0.2
    r.update("seconds", 10, 60)
    assert len(c.events) == 2
    clock.t += 0.2  # 0.6 s since the last send
    r.update("seconds", 15, 60)
    assert c.events[-1]["done"] == 15
    clock.t += 0.1
    r.update("seconds", 20, 60)
    r.flush()
    assert c.events[-1]["done"] == 20
    assert all(e["run_id"] == "r1" and e["phase_count"] == len(PHASES) for e in c.events)


def test_rate_never_exceeds_two_a_second_within_a_step():
    c, clock = FakeClient(), Clock()
    r = Reporter(c, run_id="r1", clock=clock)
    r.step("motion render")
    sent_at = []
    for i in range(200):  # 200 updates over 4 s
        clock.t += 0.02
        before = len(c.events)
        r.update("frames", i, 1260)
        if len(c.events) > before:
            sent_at.append(clock.t)
    gaps = [b - a for a, b in zip(sent_at, sent_at[1:])]
    assert gaps and min(gaps) >= 0.5 - 1e-9
    assert len(sent_at) <= 9


def test_unknown_phase_counts_on_and_message_capped():
    c = FakeClient()
    r = Reporter(c, job_id="j1")
    r.step("ingest")
    r.step("restore from storage", "x" * 500)
    ev = c.events[-1]
    assert ev["job_id"] == "j1" and ev["phase_index"] == 2 and len(ev["message"]) == 200


def test_drops_counted_and_409_stops():
    c = FakeClient([True, False, ProtocolError(409, "run_finished", "", "/progress")])
    r = Reporter(c, run_id="r1")
    r.step("ingest")
    r.step("transcribe")
    r.step("plan cut")
    r.step("cut QA")
    assert r.sent == 1 and r.dropped == 1 and r.finished
    assert len(c.events) == 3


def test_ask_always_sent():
    c, clock = FakeClient(), Clock()
    r = Reporter(c, run_id="r1", clock=clock)
    r.step("plan cut")
    r.ask("Use the wide take?")
    assert c.events[-1]["ask"] == "Use the wide take?"
