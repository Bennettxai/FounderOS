#!/usr/bin/env python3
"""Builds the FounderOS app icon from the FounderOS app-icon art.

The art (assets/brand/founderos-app-icon.png: the white FounderOS mark on a
near-black square, a byte copy of FounderOS-2.0's
desktop/resources/brand/founderos-app-icon.png) is cut to a squircle on
Apple's icon grid (824 px body on a 1024 px canvas) and written as a 1024 px
PNG and a macOS .icns. The mark itself is never redrawn.

    python3 scripts/make-icon.py [art.png] [out-dir]

Needs Pillow and macOS's iconutil. The outputs are committed, so this only
runs when the art changes.
"""
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
art_path = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parent / "assets" / "brand" / "founderos-app-icon.png"
out_dir = Path(sys.argv[2]) if len(sys.argv) > 2 else HERE.parent / "assets"
out_dir.mkdir(parents=True, exist_ok=True)

SIZE = 1024
SS = 4  # supersample, then scale down for smooth edges
BODY = 824
RADIUS = 185
INSET = (SIZE - BODY) // 2


def rounded(size: int, box, radius: int, fill, outline=None, width=0) -> Image.Image:
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(img).rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)
    return img


big = SIZE * SS
body_box = (INSET * SS, INSET * SS, (INSET + BODY) * SS - 1, (INSET + BODY) * SS - 1)
mask = rounded(big, body_box, RADIUS * SS, (255, 255, 255, 255)).resize((SIZE, SIZE), Image.LANCZOS).getchannel("A")

# The art fills the body; the squircle cuts its corners.
art = Image.open(art_path).convert("RGBA").resize((BODY, BODY), Image.LANCZOS)
icon = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
icon.paste(art, (INSET, INSET))
icon.putalpha(mask)

# A hairline rim, so the dark body keeps its edge on a dark Dock.
rim = rounded(big, body_box, RADIUS * SS, (0, 0, 0, 0), outline=(58, 58, 58, 255), width=3 * SS).resize((SIZE, SIZE), Image.LANCZOS)
icon = Image.alpha_composite(icon, rim)

png = out_dir / "icon.png"
icon.save(png)

with tempfile.TemporaryDirectory() as tmp:
    iconset = Path(tmp) / "icon.iconset"
    iconset.mkdir()
    for pt in (16, 32, 128, 256, 512):
        icon.resize((pt, pt), Image.LANCZOS).save(iconset / f"icon_{pt}x{pt}.png")
        icon.resize((pt * 2, pt * 2), Image.LANCZOS).save(iconset / f"icon_{pt}x{pt}@2x.png")
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(out_dir / "icon.icns")], check=True)

print(f"wrote {png} and {out_dir / 'icon.icns'}")
