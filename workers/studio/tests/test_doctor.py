"""M02-W03: doctor and caps."""

from pathlib import Path

from fos_worker import doctor


def make_bundle(tmp_path: Path) -> Path:
    b = tmp_path / "bundle"
    gj = b / "glassjaw"
    (gj / "glassjaw").mkdir(parents=True)
    (gj / "glassjaw" / "live.py").write_text("")
    (gj / "skills" / "brody-dialogue-cut").mkdir(parents=True)
    (gj / "skills" / "brody-dialogue-cut" / "SKILL.md").write_text("---\nname: cut\n---\n")
    (gj / "motion" / "node_modules" / "remotion").mkdir(parents=True)
    (gj / "motion" / "node_modules" / "remotion" / "package.json").write_text("{}")
    (b / "RELEASE").write_text("974cc95-0.1.0\n")
    return b


def probe(*, missing=(), platform="darwin", resolve=True, resolve_line="  ok  resolve                 DaVinci Resolve 20"):
    tools = {"ffmpeg", "ffprobe", "node", "claude", "whisper-cli", "yt-dlp", "security"} - set(missing)
    have_files = {doctor.RESOLVE_APP} if resolve else set()

    def exists(p):
        p = str(Path(p).expanduser())
        if p == doctor.RESOLVE_APP:  # never the real /Applications
            return p in have_files
        return "ggml-base.bin" in p or Path(p).exists()

    def run(argv, cwd=None, timeout=60):
        if "doctor" in argv:
            return 0, resolve_line + "\n"
        return 0, "ok"

    p = doctor.Probe(which=lambda n: f"/usr/bin/{n}" if n in tools else None, exists=exists, platform=platform,
                     env={"CLAUDE_CODE_OAUTH_TOKEN": "x"})
    p.run = run
    return p


def test_everything_present_on_a_mac_with_resolve(tmp_path):
    r = doctor.run(probe=probe(), bundle=make_bundle(tmp_path))
    assert r["ok"] and r["failing"] == []
    assert r["caps"] == ["edit", "render", "grade", "train"]
    assert r["version"] == "974cc95-0.1.0"


def test_missing_ffmpeg_fails_ffmpeg_and_drops_render(tmp_path):
    r = doctor.run(probe=probe(missing=["ffmpeg"]), bundle=make_bundle(tmp_path))
    assert r["failing"] == ["ffmpeg"]
    assert "render" not in r["caps"] and "edit" in r["caps"]
    assert r["ok"] is False


def test_grade_only_on_macos_with_resolve(tmp_path):
    b = make_bundle(tmp_path)
    assert "grade" not in doctor.run(probe=probe(platform="linux"), bundle=b)["caps"]
    assert "grade" not in doctor.run(probe=probe(resolve=False), bundle=b)["caps"]
    # Resolve installed but its scripting isn't reachable: grade is wanted, so it fails.
    r = doctor.run(probe=probe(resolve_line="FAIL  resolve   Resolve isn't running"), bundle=b)
    assert "grade" not in r["caps"] and r["failing"] == ["resolve"]
    # A cloud box asked for grade can't have it.
    r = doctor.run(probe=probe(platform="linux"), bundle=b, declared=["edit", "render", "grade"])
    assert r["failing"] == ["resolve"] and r["caps"] == ["edit", "render"]


def test_no_bundle_reports_dev_version_and_edit_missing(tmp_path):
    r = doctor.run(probe=probe(), bundle=tmp_path / "nothing")
    assert r["version"] == "dev-0.1.0"
    assert "edit" not in r["caps"] and {"glassjaw", "skills", "remotion"} <= set(r["failing"])


def test_train_needs_ytdlp_only_when_wanted(tmp_path):
    b = make_bundle(tmp_path)
    r = doctor.run(probe=probe(missing=["yt-dlp"]), bundle=b)
    assert "train" not in r["caps"] and r["ok"]
    r = doctor.run(probe=probe(missing=["yt-dlp"]), bundle=b, declared=["edit", "render", "train"])
    assert r["failing"] == ["yt-dlp"]


def test_claude_not_signed_in(tmp_path):
    p = probe()
    p.env = {}
    p.which = lambda n: f"/usr/bin/{n}" if n != "security" else None
    r = doctor.run(probe=p, bundle=make_bundle(tmp_path))
    assert "claude_signin" in r["failing"] and "edit" not in r["caps"]


def test_fake_self_checks():
    assert doctor.fake("ok")["version"] == "fake-0.1.0"
    sc = doctor.fake("selfcheck_fail")
    assert sc["ok"] is False and sc["failing"] == ["ffmpeg"] and "render" not in sc["caps"]
    assert doctor.fake("behind")["version"] == "fake-0.0.0"
    assert doctor.fake("behind", updated=True)["version"] == "fake-0.1.0"
    assert "grade" in doctor.fake("grade_mac")["caps"]
