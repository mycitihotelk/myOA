#!/usr/bin/env python3
"""Deterministically generate MyOA PWA icons (MyCiti palette)."""
import os, sys
from PIL import Image, ImageDraw, ImageFont

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")
os.makedirs(OUT, exist_ok=True)
DEEP = (30, 64, 175)      # #1e40af
DEEPER = (23, 37, 84)     # #172554
SKY = (56, 189, 248)      # #38bdf8
LIGHT = (240, 247, 255)   # #f0f7ff
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
SS = 4  # supersampling

def gradient(n):
    img = Image.new("RGB", (n, n), DEEP)
    px = img.load()
    for y in range(n):
        for x in range(n):
            t = (x + y) / (2 * (n - 1))
            # deep blue top-left -> slightly lighter blue bottom-right, staying in palette
            r = int(DEEPER[0] + (DEEP[0] - DEEPER[0]) * (1 - t) + (37 - DEEP[0]) * t * 0.0)
            # simple blend DEEPER -> #1d4ed8
            end = (29, 78, 216)
            px[x, y] = tuple(int(DEEPER[i] + (end[i] - DEEPER[i]) * t) for i in range(3))
    return img

def draw_icon(size, content_scale, rounded):
    n = size * SS
    base = gradient(n).convert("RGBA")
    d = ImageDraw.Draw(base)
    # subtle sky ring badge behind the monogram
    cx, cy = n / 2, n / 2
    R = n * 0.40 * content_scale / 0.80 if content_scale < 0.80 else n * 0.40
    R = n * 0.5 * content_scale
    d.ellipse([cx - R, cy - R, cx + R, cy + R], outline=SKY + (255,), width=max(2, int(n * 0.018 * content_scale / 0.8)))
    # monogram
    text = "MyOA"
    fs = int(n * 0.27 * (content_scale / 0.80))
    font = ImageFont.truetype(FONT, fs)
    bbox = d.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    # fit inside 78% of ring diameter
    while tw > 2 * R * 0.80:
        fs -= 2
        font = ImageFont.truetype(FONT, fs)
        bbox = d.textbbox((0, 0), text, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    tx = cx - tw / 2 - bbox[0]
    ty = cy - th / 2 - bbox[1] - n * 0.035 * (content_scale / 0.80)
    d.text((tx, ty), text, font=font, fill=LIGHT + (255,))
    # sky underline accent
    uw = tw * 0.55
    uy = cy + R * 0.48
    uh = max(2, int(n * 0.022 * (content_scale / 0.80)))
    d.rounded_rectangle([cx - uw / 2, uy, cx + uw / 2, uy + uh], radius=uh / 2, fill=SKY + (255,))
    if rounded:
        mask = Image.new("L", (n, n), 0)
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * 0.22), fill=255)
        out = Image.new("RGBA", (n, n), (0, 0, 0, 0))
        out.paste(base, (0, 0), mask)
        base = out
    return base.resize((size, size), Image.LANCZOS)

specs = [
    ("icon-192.png", 192, 0.80, True),
    ("icon-512.png", 512, 0.80, True),
    ("icon-maskable-512.png", 512, 0.62, False),  # full-bleed, content well inside 80% safe circle
    ("apple-touch-icon.png", 180, 0.80, False),   # iOS applies its own rounding; keep opaque full-bleed
    ("favicon.png", 32, 0.86, True),
]
for name, size, scale, rounded in specs:
    draw_icon(size, scale, rounded).save(os.path.join(OUT, name), "PNG", optimize=True)
    print("wrote", os.path.join(OUT, name))
