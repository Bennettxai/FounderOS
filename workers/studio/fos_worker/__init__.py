"""FounderOS Studio worker adapter (spec/modules/M02-studio.md 6.17).

M06's Go watcher (`cmd/fos-watcher`) beats, self-checks, polls and claims.
This package runs one claimed job (`fos-worker run --job <id>`), reports the
machine's Studio capabilities (`fos-worker doctor`), and is the fake worker
(`fos-worker fake`, 6.16). It speaks only the worker protocol under
/api/v1/fos-worker/studio, with the machine token from worker.json.
"""

# The adapter version. Go's release is <pipeline sha7>-<VERSION> and must
# match studio.AdapterVersion (internal/founderos/studio/types.go).
VERSION = "0.1.0"


def fake_release() -> str:
    """The release a fake worker reports (6.16)."""
    return f"fake-{VERSION}"


def release_for(sha: str) -> str:
    """The release string for a pipeline commit: <sha7>-<adapter version>."""
    return f"{sha.strip()[:7]}-{VERSION}"
