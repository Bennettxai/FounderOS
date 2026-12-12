"""Progress reporting for one run (spec/modules/M02-studio.md 6.5).

A step change always goes out at once. Numbers within a step go at most twice
a second: a newer number replaces the one waiting, and `flush` sends the last
one when the step ends. A 429 from Go (it drops events over 2 a second per
run) is counted, never retried. A 409 `run_finished` stops the reporter.
"""

from __future__ import annotations

import threading
import time
from typing import Any, Callable

from fos_worker.protocol import Client, ProtocolError

MIN_INTERVAL_S = 0.5  # 2 a second
UNITS = {"frames", "seconds", "bytes", "percent", "steps"}

# The 10 phases a Studio edit walks (6.16), in order.
PHASES = ["ingest", "transcribe", "plan cut", "cut QA", "grade plan", "conform", "motion render", "audio master", "upload", "register"]


class Reporter:
    def __init__(self, client: Client | None, *, job_id: str | None = None, run_id: str | None = None,
                 phases: list[str] | None = None, clock: Callable[[], float] = time.monotonic, min_interval: float = MIN_INTERVAL_S):
        self.client, self.job_id, self.run_id = client, job_id, run_id
        self.phases = list(phases or PHASES)
        self.clock, self.min_interval = clock, min_interval
        self.phase: str | None = None
        self.index = 0
        self.last_sent = -1e9
        self.pending: dict | None = None
        self.finished = False
        self.sent = 0
        self.dropped = 0
        self.errors = 0
        self._lock = threading.Lock()

    # ---------- what the caller says ----------
    def step(self, phase: str, message: str | None = None, *, index: int | None = None, unit: str | None = None,
             done: float | None = None, total: float | None = None) -> bool:
        """Start a phase (True) or do nothing when it is the current one (False). Numbers given here ride on the
        step event, which always passes the throttle."""
        phase = (phase or "working").strip()[:60] or "working"
        with self._lock:
            if phase == self.phase and index in (None, self.index):
                return False
            if index is not None:
                self.index = index
            elif phase in self.phases:
                self.index = self.phases.index(phase) + 1
            else:
                self.index = self.index + 1
            self.phase = phase
            self.pending = None
            nums = {"unit": unit if unit in UNITS else None, "done": done, "total": total} if unit and done is not None else {}
            self._send(self._event(message=message, **nums))
            return True

    def update(self, unit: str, done: float, total: float | None = None, message: str | None = None,
               segments: list[dict] | None = None, *, force: bool = False) -> None:
        if unit not in UNITS:
            unit = "steps"
        with self._lock:
            ev = self._event(unit=unit, done=done, total=total, message=message, segments=segments)
            if force or self.clock() - self.last_sent >= self.min_interval:
                self.pending = None
                self._send(ev)
            else:
                self.pending = ev

    def note(self, message: str, sleep: Callable[[float], None] = time.sleep) -> None:
        """A message in the current phase that Go keeps: it waits out the 0.5 s window rather than being dropped."""
        self.update("steps", 0, None, message)
        self.flush(wait=True, sleep=sleep)

    def ask(self, question: str, sleep: Callable[[float], None] = time.sleep, tries: int = 4) -> bool:
        """A run question (6.5). Go throttles it like a number (only step changes skip the 2-a-second limit), so it
        waits out the window and is sent again if Go dropped it. True once Go has it."""
        for _ in range(tries):
            gap = self.min_interval - (self.clock() - self.last_sent)
            if gap > 0:
                sleep(gap)
            with self._lock:
                self.pending = None
                before = self.sent
                self._send(self._event(ask=question[:300]))
                if self.sent > before:
                    return True
            if self.finished or self.client is None:
                return False
        return False

    def flush(self, wait: bool = False, sleep: Callable[[float], None] = time.sleep) -> None:
        """Send the number waiting. With wait, first let the 0.5 s window pass, so Go takes it instead of dropping it."""
        if wait:
            gap = self.min_interval - (self.clock() - self.last_sent)
            if gap > 0 and self.pending:
                sleep(gap)
        with self._lock:
            if self.pending:
                ev, self.pending = self.pending, None
                self._send(ev)

    # ---------- internals ----------
    def _event(self, **extra: Any) -> dict:
        count = max(len(self.phases), self.index, 1)
        ev: dict[str, Any] = {"phase": self.phase or "starting", "phase_index": max(1, min(self.index, count)), "phase_count": count}
        if self.run_id:
            ev["run_id"] = self.run_id
        elif self.job_id:
            ev["job_id"] = self.job_id
        for k, v in extra.items():
            if v is None or v == []:
                continue
            if k == "message":
                v = str(v)[:200]
            ev[k] = v
        return ev

    def _send(self, ev: dict) -> None:
        if self.finished or self.client is None:
            self.last_sent = self.clock()
            return
        try:
            if self.client.progress(ev):
                self.sent += 1
            else:
                self.dropped += 1
        except ProtocolError as e:
            if e.status == 409:  # run_finished: nothing more to say
                self.finished = True
            else:  # reporting never breaks the job
                self.errors += 1
        finally:
            # Timed from when Go answered: Go counts the 0.5 s from when it took the last event.
            self.last_sent = self.clock()
