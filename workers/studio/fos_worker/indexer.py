"""The footage_index job (spec/modules/M02-studio.md 6.7, item M02-W06). FounderOS code; no glassjaw.

On the worker, for one clip:
  probe        ffprobe: duration, size, fps, codec, audio, camera and capture time from the
               file's own tags, sha256
  shots        PySceneDetect's content detector on a 320 px decode (ffmpeg's scdet if
               PySceneDetect isn't installed); cuts under 0.5 s merged, shots over 20 s split
  keyframes    3 per shot (start, middle, end), 480 px JPEG; Go makes the middle one the thumb
  transcript   whisper-cli when the clip has audio and a whisper.cpp model is on the machine;
               otherwise skipped, with the reason on the job's status line
  sheets       one 3x3 contact sheet of middle keyframes per 9 shots, each cell labelled with
               its shot number and timecode
  register     uploads through the worker routes, then POST /footage/:clip_id/index

A photo gets its probe and one 480 px thumb. Captions and tags are not made
here: Go tags the shots with its own model access (`fos-studio-tag`, the
`cheap` role, metered per workspace; Q-S7) as soon as the index lands, then
ingests the clip into OptimalEngine. Faces are off: there is no face code
(SPEC Q7).
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

from fos_worker.progress import Reporter
from fos_worker.protocol import Client, ProtocolError

PHASES = ["probe", "shots", "keyframes", "transcript", "sheets", "register"]
MAX_SHOT_MS = 20_000
MIN_SHOT_MS = 500
DECODE_PX = 320
KEYFRAME_PX = 480
SHEET_CELLS = 9
PHOTO_EXT = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".tif", ".tiff", ".dng"}
PHOTO_CODECS = {"mjpeg", "png", "hevc_image", "webp", "tiff", "heif"}
WHISPER_MODELS = ["~/.cache/whisper-cpp/ggml-large-v3-turbo.bin", "~/.cache/whisper/ggml-large-v3-turbo.bin", "~/.cache/whisper-cpp/ggml-base.bin"]
FONTS = ["/System/Library/Fonts/Supplemental/Arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
         "/usr/share/fonts/dejavu/DejaVuSans.ttf", "/Library/Fonts/Arial.ttf"]


class IndexError_(Exception):
    pass


@dataclass
class Tools:
    ffmpeg: str | None = field(default_factory=lambda: shutil.which("ffmpeg"))
    ffprobe: str | None = field(default_factory=lambda: shutil.which("ffprobe"))
    whisper: str | None = field(default_factory=lambda: shutil.which("whisper-cli"))
    model: str | None = "auto"  # "auto": glassjaw's lookup; None: no model

    def __post_init__(self) -> None:
        if self.model == "auto":
            self.model = whisper_model()


def whisper_model() -> str | None:
    """glassjaw's lookup (transcribe.find_model at 974cc95): GLASSJAW_WHISPER_MODEL, then its candidates."""
    cands = ([os.environ["GLASSJAW_WHISPER_MODEL"]] if os.environ.get("GLASSJAW_WHISPER_MODEL") else []) + WHISPER_MODELS
    for c in cands:
        p = Path(c).expanduser()
        if p.is_file():
            return str(p)
    return None


def _run(argv: list[str], timeout: float = 600) -> subprocess.CompletedProcess:
    return subprocess.run(argv, capture_output=True, text=True, timeout=timeout)


# ---------- probe ----------
def _fps(rate: str | None) -> float | None:
    if not rate or rate in ("0/0", "0"):
        return None
    try:
        if "/" in rate:
            a, b = rate.split("/")
            return round(float(a) / float(b), 3) if float(b) else None
        return round(float(rate), 3)
    except ValueError:
        return None


def _when(v: str | None) -> str | None:
    if not v:
        return None
    try:
        d = datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.year < 1990:  # an unset camera clock
        return None
    return (d if d.tzinfo else d.replace(tzinfo=timezone.utc)).astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for b in iter(lambda: fh.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def probe(path: Path, tools: Tools) -> dict:
    if not tools.ffprobe:
        raise IndexError_("ffprobe isn't installed on this worker")
    r = _run([tools.ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)], 120)
    if r.returncode != 0:
        raise IndexError_(f"ffprobe couldn't read {path.name}: {r.stderr.strip()[-200:]}")
    j = json.loads(r.stdout or "{}")
    streams = j.get("streams") or []
    v = next((s for s in streams if s.get("codec_type") == "video"), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    fmt = j.get("format") or {}
    tags = {k.lower(): str(val) for k, val in {**(fmt.get("tags") or {}), **((v or {}).get("tags") or {})}.items()}
    make = tags.get("com.apple.quicktime.make") or tags.get("make")
    model = tags.get("com.apple.quicktime.model") or tags.get("model")
    camera = " ".join(x for x in (make, model) if x).strip() or None
    dur = fmt.get("duration") or (v or {}).get("duration")
    width, height = (v or {}).get("width"), (v or {}).get("height")
    rot = str(((v or {}).get("tags") or {}).get("rotate") or "")
    for sd in (v or {}).get("side_data_list") or []:
        if "rotation" in sd:
            rot = str(sd["rotation"])
    if rot.lstrip("-") in ("90", "270") and width and height:
        width, height = height, width
    return {
        "duration_ms": int(round(float(dur) * 1000)) if dur not in (None, "N/A") else None,
        "width": width, "height": height,
        "fps": _fps((v or {}).get("avg_frame_rate") or (v or {}).get("r_frame_rate")),
        "vcodec": (v or {}).get("codec_name"),
        "has_audio": a is not None,
        "camera": camera[:80] if camera else None,
        "captured_at": _when(tags.get("com.apple.quicktime.creationdate") or tags.get("creation_time")),
        "sha256": sha256(path),
    }


def is_photo(path: Path, p: dict) -> bool:
    if path.suffix.lower() in PHOTO_EXT:
        return True
    return p.get("vcodec") in PHOTO_CODECS and not p.get("has_audio") and (p.get("duration_ms") or 0) <= 100


# ---------- shots ----------
def normalize(cuts_ms: list[int], duration_ms: int) -> list[tuple[int, int]]:
    """Shots from cut points: under 0.5 s merged into a neighbour, over 20 s split evenly."""
    if duration_ms <= 0:
        return []
    bounds = sorted({0, duration_ms, *(int(c) for c in cuts_ms if 0 < c < duration_ms)})
    shots = list(zip(bounds, bounds[1:]))
    merged: list[list[int]] = []
    for a, b in shots:
        if merged and b - a < MIN_SHOT_MS:
            merged[-1][1] = b
        else:
            merged.append([a, b])
    if len(merged) > 1 and merged[0][1] - merged[0][0] < MIN_SHOT_MS:
        merged[1][0] = merged[0][0]
        merged.pop(0)
    out: list[tuple[int, int]] = []
    for a, b in merged:
        n = max(1, math.ceil((b - a) / MAX_SHOT_MS))
        step = (b - a) / n
        edges = [a + round(i * step) for i in range(n)] + [b]
        out += list(zip(edges, edges[1:]))
    return out


def detect_cuts(path: Path, p: dict, tools: Tools) -> tuple[list[int], str]:
    """Cut points in ms and the detector used."""
    width = p.get("width") or DECODE_PX
    try:
        from scenedetect import ContentDetector, SceneManager, open_video

        video = open_video(str(path))
        sm = SceneManager()
        sm.auto_downscale = False
        sm.downscale = max(1, int(width) // DECODE_PX)
        sm.add_detector(ContentDetector(threshold=27.0, min_scene_len=max(1, int((p.get("fps") or 30) * MIN_SHOT_MS / 1000))))
        sm.detect_scenes(video)
        scenes = sm.get_scene_list()
        secs = [getattr(s, "seconds", None) if not callable(getattr(s, "seconds", None)) else None for s, _e in scenes[1:]]
        secs = [x if isinstance(x, (int, float)) else s.get_seconds() for x, (s, _e) in zip(secs, scenes[1:])]
        return [int(round(x * 1000)) for x in secs], "pyscenedetect"
    except ImportError:
        pass
    if not tools.ffmpeg:
        raise IndexError_("ffmpeg isn't installed on this worker")
    r = _run([tools.ffmpeg, "-hide_banner", "-nostats", "-i", str(path), "-an", "-vf", f"scale={DECODE_PX}:-2,scdet=threshold=10",
              "-f", "null", "-"], 1800)
    cuts = [int(round(float(m) * 1000)) for m in re.findall(r"lavfi\.scd\.time:\s*([0-9.]+)", r.stderr)]
    return cuts, "ffmpeg-scdet"


# ---------- frames ----------
def _scale(px: int) -> str:
    return f"scale='if(gte(iw,ih),{px},-2)':'if(gte(iw,ih),-2,{px})'"


def frame(path: Path, at_ms: int, out: Path, tools: Tools, px: int = KEYFRAME_PX) -> Path:
    if not tools.ffmpeg:
        raise IndexError_("ffmpeg isn't installed on this worker")
    seek = ["-ss", f"{at_ms / 1000:.3f}"] if at_ms > 0 else []  # -ss 0 on a still writes nothing
    r = _run([tools.ffmpeg, "-loglevel", "error", "-y", *seek, "-i", str(path), "-frames:v", "1",
              "-vf", _scale(px), "-q:v", "4", str(out)], 120)
    if r.returncode != 0 or not out.exists():
        raise IndexError_(f"ffmpeg couldn't take a frame at {at_ms} ms: {r.stderr.strip()[-200:]}")
    return out


def keyframe_times(a: int, b: int, duration_ms: int) -> list[int]:
    end = max(a, min(b, duration_ms) - 100)
    return [min(a + 50, end), (a + b) // 2, end]


def clock(ms: int) -> str:
    s = ms // 1000
    return f"{s // 60}:{s % 60:02d}"


def sheet(images: list[Path], labels: list[str], out: Path, tools: Tools, portrait: bool) -> Path:
    """A 3x3 contact sheet; empty cells are black; each cell carries its label when a font is there."""
    if not tools.ffmpeg:
        raise IndexError_("ffmpeg isn't installed on this worker")
    cw, ch = (180, 320) if portrait else (320, 180)
    font = next((f for f in FONTS if Path(f).is_file()), None)

    def attempt(with_labels: bool) -> bool:
        argv = [tools.ffmpeg, "-loglevel", "error", "-y"]
        for img in images:
            argv += ["-i", str(img)]
        parts = []
        for i in range(SHEET_CELLS):
            if i < len(images):
                f = f"[{i}:v]scale={cw}:{ch}:force_original_aspect_ratio=decrease,pad={cw}:{ch}:(ow-iw)/2:(oh-ih)/2:black"
                if with_labels and font:
                    text = labels[i].replace("\\", "").replace(":", "\\:").replace("'", "")
                    f += f",drawtext=fontfile={font}:text='{text}':x=6:y=6:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4"
            else:
                f = f"color=c=black:s={cw}x{ch}:d=1"
            parts.append(f + f"[c{i}]")
        layout = "|".join(f"{(i % 3) * cw}_{(i // 3) * ch}" for i in range(SHEET_CELLS))
        graph = ";".join(parts) + ";" + "".join(f"[c{i}]" for i in range(SHEET_CELLS)) + f"xstack=inputs={SHEET_CELLS}:layout={layout}[s]"
        argv += ["-filter_complex", graph, "-map", "[s]", "-frames:v", "1", "-q:v", "4", str(out)]
        return _run(argv, 120).returncode == 0 and out.exists()

    if attempt(True) or attempt(False):
        return out
    raise IndexError_("ffmpeg couldn't build the contact sheet")


# ---------- transcript ----------
def transcribe(path: Path, p: dict, work: Path, tools: Tools) -> tuple[list[dict], str | None]:
    """(segments, None), or ([], the reason it was skipped)."""
    if not p.get("has_audio"):
        return [], "the clip has no audio"
    if not tools.whisper:
        return [], "Not configured: whisper-cli isn't installed on this worker"
    if not tools.model:
        return [], "Not configured: no whisper.cpp model on this worker (set GLASSJAW_WHISPER_MODEL)"
    wav = work / "audio.wav"
    r = _run([tools.ffmpeg or "ffmpeg", "-loglevel", "error", "-y", "-i", str(path), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav)], 900)
    if r.returncode != 0:
        return [], "ffmpeg couldn't extract the audio"
    base = work / "transcript"
    r = _run([tools.whisper, "-m", tools.model, "-f", str(wav), "-l", "auto", "-oj", "-of", str(base), "-np"], 3600)
    out = base.with_suffix(".json")
    if r.returncode != 0 or not out.exists():
        return [], f"whisper-cli failed: {(r.stderr or '').strip()[-160:]}"
    data = json.loads(out.read_text(errors="replace") or "{}")
    segs = []
    for s in data.get("transcription") or []:
        text = re.sub(r"\s+", " ", str(s.get("text") or "")).strip()
        off = s.get("offsets") or {}
        if not text or text.startswith("[") and text.endswith("]"):  # [BLANK_AUDIO], [Music]
            continue
        a, b = int(off.get("from") or 0), int(off.get("to") or 0)
        if b > a:
            segs.append({"t_in_ms": a, "t_out_ms": b, "text": text[:4000]})
    return segs, None


# ---------- the job ----------
@dataclass
class Outcome:
    clip_id: str
    shots: int
    photo: bool
    transcript_segments: int
    transcript_skipped: str | None
    detector: str | None


def index(client: Client, job: dict, work: Path, *, tools: Tools | None = None, rep: Reporter | None = None,
          cancelled: Callable[[], bool] = lambda: False, log: Callable[[str], None] = lambda _m: None) -> Outcome:
    tools = tools or Tools()
    inputs = job.get("inputs") or []
    if not inputs:
        raise IndexError_("the footage job carries no clip")
    inp = inputs[0]
    if not inp.get("url"):
        fresh = client.inputs(job["id"]).get("inputs") or []
        inp = next((i for i in fresh if i.get("clip_id") == inp.get("clip_id")), inp)
    rep = rep or Reporter(client, job_id=job["id"], run_id=job.get("run_id"), phases=PHASES)
    rep.phases = PHASES
    work.mkdir(parents=True, exist_ok=True)
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", str(inp.get("filename") or "clip"))[:100] or "clip"
    src = work / name
    rep.step("probe", f"Fetching {inp.get('filename')}")
    client.download(inp["url"], src, (inp.get("sha256") or "").lower() or None)
    p = probe(src, tools)
    clip = str(inp["clip_id"])

    if is_photo(src, p):
        thumb = frame(src, 0, work / "thumb.jpg", tools)
        rep.step("register", "Registering the photo")
        tid = client.upload(thumb, "thumb.jpg", "image/jpeg")
        client.footage_index(clip, {"probe": p, "photo": {"thumb_upload_id": tid}})
        return Outcome(clip, 0, True, 0, None, None)

    rep.step("shots", "Finding the shots")
    cuts, detector = detect_cuts(src, p, tools)
    shots = normalize(cuts, int(p.get("duration_ms") or 0))
    if not shots:
        raise IndexError_(f"{inp.get('filename')} has no duration")
    if cancelled():
        raise InterruptedError()

    rep.step("keyframes", f"{len(shots)} shots")
    rows, mids = [], []
    for i, (a, b) in enumerate(shots):
        ids = []
        for k, t in enumerate(keyframe_times(a, b, int(p["duration_ms"]))):
            img = frame(src, t, work / f"s{i:04d}k{k}.jpg", tools)
            if k == 1:
                mids.append(img)
            ids.append(client.upload(img, f"k{k}.jpg", "image/jpeg"))
        rows.append({"t_in_ms": a, "t_out_ms": b, "keyframe_upload_ids": ids})
        rep.update("steps", i + 1, len(shots))
        if cancelled():
            raise InterruptedError()

    rep.step("transcript", "Transcribing")
    segs, skipped = transcribe(src, p, work, tools)
    if skipped:
        log(f"[index] transcript skipped: {skipped}")
        rep.note(f"Transcript skipped: {skipped}"[:200])
        try:
            client.set_status_line(job["id"], f"Transcript skipped: {skipped}"[:200])
        except ProtocolError:
            pass

    rep.step("sheets", "Making contact sheets")
    portrait = bool(p.get("height") and p.get("width") and p["height"] > p["width"])
    sheet_ids = []
    for g in range(0, len(mids), SHEET_CELLS):
        imgs = mids[g:g + SHEET_CELLS]
        labels = [f"{g + j + 1}  {clock(shots[g + j][0])}" for j in range(len(imgs))]
        out = sheet(imgs, labels, work / f"sheet-{g // SHEET_CELLS + 1}.jpg", tools, portrait)
        sheet_ids.append(client.upload(out, out.name, "image/jpeg"))

    rep.step("register", "Registering the index")
    client.footage_index(clip, {"probe": p, "shots": rows, "transcript": segs, "sheet_upload_ids": sheet_ids})
    return Outcome(clip, len(rows), False, len(segs), skipped, detector)
