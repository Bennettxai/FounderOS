"""Small test media made with ffmpeg in a temp folder (nothing large is committed)."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path

FFMPEG = shutil.which("ffmpeg")
SAY = shutil.which("say")
SPEECH = "So this is the night walk through Austin. And that is the whole city lit up."


def _ff(*args: str) -> None:
    subprocess.run([FFMPEG, "-loglevel", "error", "-y", *args], check=True, timeout=300)


def clip_12s(dest: Path) -> Path:
    """12 s, 640x360 at 30 fps, three 4 s scenes with hard cuts, speech (macOS say) or a tone, camera and time tags."""
    out = dest / "C4934.MP4"
    audio = ["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=16000:duration=12"]
    if SAY:
        aiff = dest / "speech.aiff"
        subprocess.run([SAY, "-o", str(aiff), SPEECH], check=True, timeout=60)
        audio = ["-i", str(aiff)]
    _ff("-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=4", "-f", "lavfi", "-i", "color=c=0x2040c0:s=640x360:r=30:d=4",
        "-f", "lavfi", "-i", "smptebars=s=640x360:r=30:d=4", *audio,
        "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a]apad=whole_dur=12[a]", "-map", "[v]", "-map", "[a]", "-t", "12",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "30", "-c:a", "aac", "-b:a", "64k", "-movflags", "use_metadata_tags",
        "-metadata", "com.apple.quicktime.make=Sony", "-metadata", "com.apple.quicktime.model=FX3",
        "-metadata", "creation_time=2026-11-19T21:04:00Z", str(out))
    return out


def clip_single_scene(dest: Path, seconds: int, name: str = "GX010001.MP4", size: str = "320x180", rate: int = 30) -> Path:
    out = dest / name
    _ff("-f", "lavfi", "-i", f"testsrc2=s={size}:r={rate}:d={seconds}", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", str(out))
    return out


def photo(dest: Path) -> Path:
    out = dest / "IMG_5316.JPG"
    _ff("-f", "lavfi", "-i", "testsrc2=s=1920x1080:d=1", "-frames:v", "1", str(out))
    return out


def size_of(path: Path) -> tuple[int, int]:
    r = subprocess.run([shutil.which("ffprobe"), "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                        "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True)
    w, h = r.stdout.strip().split(",")[:2]
    return int(w), int(h)
