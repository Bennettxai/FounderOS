"""M02-W04: the brief (shots with timecodes, cap 12,000) and the session command."""

from fos_worker import brief, session

CLIP = "c0000000-0000-0000-0000-000000000001"


def claim(**kw):
    j = {"id": "j1", "ref": 42, "kind": "revise", "edit_id": "e1", "edit_name": "Austin reel", "format": "short-form", "graded": False,
         "skip_grade": False, "owner": "Brody", "ask": "Use the night shot at 0:14",
         "notes": [{"id": "n1", "at_ms": None, "body": "Tighten the open"}, {"id": "n2", "at_ms": 14500, "body": "Swap this shot"}],
         "shots": [{"shot_id": "s1", "clip_id": CLIP, "t_in_ms": 64200, "t_out_ms": 71900, "at_ms": 14000},
                   {"shot_id": "s2", "clip_id": CLIP, "t_in_ms": 5000, "t_out_ms": 9000, "at_ms": None}],
         "style": {"id": "st", "name": "Night walk", "notes": "Slow zooms", "graded": None}, "skills": [{"slug": "brody-dialogue-cut", "version": "a1b2c3d4e5f6"}],
         "brief": "Must:\n- no em dashes\nPrefer:\n- small captions", "idea": None,
         "inputs": [{"clip_id": CLIP, "filename": "C4934.MP4", "shoot_id": "sh1", "url": "/m"}], "run_id": "r1"}
    j.update(kw)
    return j


def build(j, can_grade=False):
    return brief.build(j, shim_url="http://127.0.0.1:5123", token="tok", library_root="/lib", can_grade=can_grade)


def test_shots_written_with_timecodes():
    t = build(claim())
    assert "- Use shot s1 (C4934.MP4 1:04.2-1:11.9) at 0:14" in t
    assert "- Use shot s2 (C4934.MP4 0:05.0-0:09.0) at anywhere" in t


def test_notes_general_or_at_timecode_and_rules():
    t = build(claim())
    assert "- note n1 general: Tighten the open" in t
    assert "- note n2 at 0:14: Swap this shot" in t
    assert "Rules from FounderOS:\nMust:\n- no em dashes" in t
    assert "02 Raw Footage/sh1/" in t
    assert "uv run python -m glassjaw.live run --request 42 --edit e1 --kind revise -- <glassjaw args>" in t
    assert "curl http://127.0.0.1:5123/api/webhooks/glassjaw/notes/<note id> -sS -X PATCH" in t
    assert "curl http://127.0.0.1:5123/api/webhooks/glassjaw/versions -sS -X POST" in t


def test_cap_12000_cuts_rules_first_and_keeps_the_working_rules():
    t = build(claim(brief="rule line\n" * 3000))
    assert len(t) <= 12_000
    assert "(cut to fit)" in t
    assert "How to work:" in t and "glassjaw.live run --request 42" in t
    assert "- Use shot s1" in t and "- note n2" in t  # notes and shots survive when cutting rules is enough


def test_cap_cuts_notes_after_rules():
    many = [{"id": f"n{i}", "at_ms": i * 1000, "body": "x" * 200} for i in range(100)]
    t = build(claim(notes=many, brief="r" * 5000))
    assert len(t) <= 12_000 and "How to work:" in t and "Rules from FounderOS" not in t


def test_grade_sections():
    assert "cannot colour grade" in build(claim())
    assert "--until preview" in build(claim())
    assert "grades in DaVinci Resolve itself" in build(claim(), can_grade=True)
    assert "--no-resolve" in build(claim(graded=True))
    assert "--no-resolve" in build(claim(skip_grade=True))
    g = build(claim(kind="grade", ask="job SAMPLE-H1B2", notes=[], shots=[]))
    assert "handoff-pull --job <job id>" in g and "handoff-push" in g and "versions" not in g


def test_session_never_skips_permissions():
    argv = session.command("brief")
    assert argv[:4] == ["claude", "-p", "brief", "--permission-mode"]
    assert argv[4] == "acceptEdits"
    assert argv[argv.index("--allowedTools") + 1] == "Bash(uv run *) Bash(curl http://127.0.0.1:*) Read Edit Write Glob Grep"
    assert not any("dangerously" in a or "bypassPermissions" in a for a in argv)


def test_session_env_points_glassjaw_at_the_shim(tmp_path):
    env = session.env_for(shim_url="http://127.0.0.1:5123", token="tok", worker_id="w1", library_root=tmp_path, rclone_conf=tmp_path / "r.conf",
                          ref=42, edit_id="e1", base={"GLADOS_SSH": "brodes@100.88.127.26", "PATH": "/bin"})
    assert env["GLADOS_URL"] == "http://127.0.0.1:5123" and env["GLADOS_SSH"] == "" and env["GLASSJAW_WORKER_TOKEN"] == "tok"
    assert env["GLASSJAW_EDITOR"] == "w1" and env["GLASSJAW_LIBRARY_TEAM_DRIVE"] == "" and env["GLASSJAW_DRIVE_REMOTE"] == "fos:"
    assert env["GLADOS_MEDIA_ROOT"] == str(tmp_path) and env["GLASSJAW_REQUEST_ID"] == "42" and env["PATH"] == "/bin"
