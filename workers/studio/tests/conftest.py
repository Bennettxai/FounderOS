import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from mockserver import Mock  # noqa: E402

from fos_worker.protocol import Client  # noqa: E402


@pytest.fixture
def mock():
    m = Mock()
    m.url = m.start()
    yield m
    m.stop()


@pytest.fixture
def worker(mock):
    """A worker token on the mock, and a client for it with no real sleeping between retries."""
    token = mock.worker("Edit bay Mac")
    return token, Client(mock.url, token, backoff=0.001, sleep=lambda _s: None)


@pytest.fixture(autouse=True)
def isolated_home(tmp_path, monkeypatch):
    """Nothing a test does touches the real ~/.fos-worker, ~/fos-work or worker.json."""
    monkeypatch.setenv("FOS_WORKER_STATE", str(tmp_path / "state"))
    monkeypatch.setenv("FOS_WORK_ROOT", str(tmp_path / "work"))
    monkeypatch.setenv("FOS_WORKER_CONFIG", str(tmp_path / "worker.json"))
    monkeypatch.setenv("FOS_WORKER_BUNDLE", str(tmp_path / "bundle"))
    monkeypatch.delenv("FOS_WORKER_FAKE", raising=False)
    import fos_worker.fake as fake

    fake._synced = False
