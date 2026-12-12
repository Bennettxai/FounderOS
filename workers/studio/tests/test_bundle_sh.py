"""M02-W08 under pytest: runs tests/test_bundle.sh (the bundle build and shellcheck)."""

import subprocess
from pathlib import Path


def test_bundle_sh():
    r = subprocess.run(["bash", str(Path(__file__).with_name("test_bundle.sh"))], capture_output=True, text=True, timeout=600)
    assert r.returncode == 0, r.stdout + r.stderr
