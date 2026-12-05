#!/usr/bin/env python3
"""
Zero-dependency crisp 256px transparent PNG icon renderer using Pillow (4x supersampled).
Supports ppt-studio's curated business/tech icon catalog so .pptx builds never
require external npm packages like sharp or react-icons.
"""
import argparse
import math
import os
import sys
from PIL import Image, ImageDraw


def hex_to_rgba(raw: str) -> tuple[int, int, int, int]:
    cleaned = str(raw or "FFFFFF").strip().lstrip("#")
    if len(cleaned) != 6:
        cleaned = "FFFFFF"
    return (int(cleaned[0:2], 16), int(cleaned[2:4], 16), int(cleaned[4:6], 16), 255)


def normalize_key(spec: str) -> str:
    name = str(spec or "").split("/")[-1].lower()
    for prefix in ("fa", "md", "hi", "bi", "io", "ri", "lucide"):
        if name.startswith(prefix) and len(name) > len(prefix) + 2:
            name = name[len(prefix):]
            break
    return name


def draw_icon(kind: str, draw: ImageDraw.ImageDraw, s: int, color: tuple[int, int, int, int]):
    w = max(8, s // 14)
    p = s * 0.18
    q = s * 0.82
    mid = s * 0.5

    if any(k in kind for k in ("chartline", "trend", "line", "growth")):
        draw.line([(p, q), (q, q)], fill=color, width=w)
        draw.line([(p, p), (p, q)], fill=color, width=w)
        pts = [(p + s * 0.08, q - s * 0.14), (s * 0.42, s * 0.56), (s * 0.58, s * 0.62), (q - s * 0.04, p + s * 0.1)]
        draw.line(pts, fill=color, width=w, joint="curve")
        for x, y in pts:
            r = w * 0.65
            draw.ellipse([x - r, y - r, x + r, y + r], fill=color)
        return

    if any(k in kind for k in ("chartbar", "bar", "analytics")):
        draw.line([(p, q), (q, q)], fill=color, width=w)
        bars = [(0.24, 0.54), (0.44, 0.36), (0.64, 0.22)]
        bw = s * 0.13
        for bx, by in bars:
            draw.rounded_rectangle([s * bx, s * by, s * bx + bw, q - w * 0.6], radius=w // 2, fill=color)
        return

    if any(k in kind for k in ("chartpie", "pie")):
        draw.pieslice([p, p, q, q], start=35, end=340, fill=color)
        draw.pieslice([p + s * 0.06, p - s * 0.04, q + s * 0.06, q - s * 0.04], start=348, end=28, fill=color)
        return

    if any(k in kind for k in ("user", "team", "people", "group")):
        # Center person
        draw.ellipse([s * 0.38, s * 0.22, s * 0.62, s * 0.46], fill=color)
        draw.pieslice([s * 0.24, s * 0.50, s * 0.76, s * 0.96], start=180, end=360, fill=color)
        # Side dots
        draw.ellipse([s * 0.17, s * 0.34, s * 0.33, s * 0.50], fill=color)
        draw.ellipse([s * 0.67, s * 0.34, s * 0.83, s * 0.50], fill=color)
        return

    if any(k in kind for k in ("rocket", "launch", "fast")):
        draw.polygon([(mid, p), (s * 0.66, s * 0.42), (s * 0.60, s * 0.68), (s * 0.40, s * 0.68), (s * 0.34, s * 0.42)], fill=color)
        draw.polygon([(s * 0.34, s * 0.54), (s * 0.20, s * 0.70), (s * 0.38, s * 0.68)], fill=color)
        draw.polygon([(s * 0.66, s * 0.54), (s * 0.80, s * 0.70), (s * 0.62, s * 0.68)], fill=color)
        draw.polygon([(s * 0.44, s * 0.72), (s * 0.56, s * 0.72), (mid, s * 0.88)], fill=color)
        return

    if any(k in kind for k in ("flag", "milestone")):
        draw.line([(s * 0.28, p), (s * 0.28, q)], fill=color, width=w)
        draw.polygon([(s * 0.30, p + s * 0.02), (s * 0.78, s * 0.30), (s * 0.30, s * 0.52)], fill=color)
        return

    if any(k in kind for k in ("check", "done", "ok")):
        draw.ellipse([p, p, q, q], outline=color, width=w)
        draw.line([(s * 0.34, s * 0.52), (s * 0.46, s * 0.64), (s * 0.68, s * 0.38)], fill=color, width=w, joint="curve")
        return

    if any(k in kind for k in ("shield", "security", "lock")):
        draw.polygon([
            (mid, p), (s * 0.78, s * 0.28), (s * 0.74, s * 0.58),
            (mid, q), (s * 0.26, s * 0.58), (s * 0.22, s * 0.28)
        ], outline=color, width=w)
        draw.line([(s * 0.38, s * 0.50), (s * 0.47, s * 0.60), (s * 0.64, s * 0.40)], fill=color, width=w)
        return

    if any(k in kind for k in ("layer", "stack", "arch")):
        for dy in (-0.16, 0.0, 0.16):
            cy = mid + s * dy
            pts = [(mid, cy - s * 0.11), (q, cy), (mid, cy + s * 0.11), (p, cy)]
            if dy < 0:
                draw.polygon(pts, fill=color)
            else:
                draw.line([pts[3], pts[2], pts[1]], fill=color, width=w, joint="curve")
        return

    if any(k in kind for k in ("bolt", "zap", "flash", "speed")):
        draw.polygon([
            (s * 0.56, p), (s * 0.26, s * 0.54), (s * 0.48, s * 0.54),
            (s * 0.42, q), (s * 0.74, s * 0.44), (s * 0.52, s * 0.44)
        ], fill=color)
        return

    if any(k in kind for k in ("clock", "time", "schedule")):
        draw.ellipse([p, p, q, q], outline=color, width=w)
        draw.line([(mid, mid), (mid, s * 0.31)], fill=color, width=w)
        draw.line([(mid, mid), (s * 0.66, s * 0.58)], fill=color, width=w)
        return

    if any(k in kind for k in ("bullseye", "target", "aim")):
        draw.ellipse([p, p, q, q], outline=color, width=w)
        draw.ellipse([s * 0.32, s * 0.32, s * 0.68, s * 0.68], outline=color, width=w)
        draw.ellipse([s * 0.44, s * 0.44, s * 0.56, s * 0.56], fill=color)
        return

    if any(k in kind for k in ("cog", "gear", "setting", "process")):
        draw.ellipse([s * 0.34, s * 0.34, s * 0.66, s * 0.66], outline=color, width=w)
        for deg in range(0, 360, 45):
            rad = math.radians(deg)
            x1 = mid + math.cos(rad) * s * 0.21
            y1 = mid + math.sin(rad) * s * 0.21
            x2 = mid + math.cos(rad) * s * 0.32
            y2 = mid + math.sin(rad) * s * 0.32
            draw.line([(x1, y1), (x2, y2)], fill=color, width=w)
        return

    if any(k in kind for k in ("database", "data", "storage")):
        draw.ellipse([s * 0.24, s * 0.20, s * 0.76, s * 0.36], outline=color, width=w)
        draw.arc([s * 0.24, s * 0.42, s * 0.76, s * 0.58], start=0, end=180, fill=color, width=w)
        draw.arc([s * 0.24, s * 0.64, s * 0.76, s * 0.80], start=0, end=180, fill=color, width=w)
        draw.line([(s * 0.24, s * 0.28), (s * 0.24, s * 0.72)], fill=color, width=w)
        draw.line([(s * 0.76, s * 0.28), (s * 0.76, s * 0.72)], fill=color, width=w)
        return

    if any(k in kind for k in ("bulb", "idea", "insight")):
        draw.ellipse([s * 0.29, s * 0.20, s * 0.71, s * 0.62], outline=color, width=w)
        draw.line([(s * 0.38, s * 0.68), (s * 0.62, s * 0.68)], fill=color, width=w)
        draw.line([(s * 0.42, s * 0.78), (s * 0.58, s * 0.78)], fill=color, width=w)
        return

    if any(k in kind for k in ("compass", "drafting", "direction")):
        draw.ellipse([p, p, q, q], outline=color, width=w)
        draw.polygon([(s * 0.64, s * 0.36), (s * 0.54, s * 0.54), (s * 0.36, s * 0.64), (s * 0.46, s * 0.46)], fill=color)
        return

    if any(k in kind for k in ("globe", "world", "net")):
        draw.ellipse([p, p, q, q], outline=color, width=w)
        draw.ellipse([s * 0.36, p, s * 0.64, q], outline=color, width=max(6, w - 2))
        draw.line([(p, mid), (q, mid)], fill=color, width=max(6, w - 2))
        return

    if any(k in kind for k in ("trophy", "award", "win")):
        draw.chord([s * 0.28, s * 0.20, s * 0.72, s * 0.62], start=0, end=180, fill=color)
        draw.rectangle([s * 0.28, s * 0.22, s * 0.72, s * 0.42], fill=color)
        draw.line([(mid, s * 0.60), (mid, s * 0.76)], fill=color, width=w)
        draw.line([(s * 0.34, s * 0.78), (s * 0.66, s * 0.78)], fill=color, width=w)
        return

    if any(k in kind for k in ("code", "dev", "terminal")):
        draw.line([(s * 0.38, s * 0.34), (s * 0.22, mid), (s * 0.38, s * 0.66)], fill=color, width=w, joint="curve")
        draw.line([(s * 0.62, s * 0.34), (s * 0.78, mid), (s * 0.62, s * 0.66)], fill=color, width=w, joint="curve")
        draw.line([(s * 0.54, s * 0.28), (s * 0.46, s * 0.72)], fill=color, width=w)
        return

    if any(k in kind for k in ("exclamation", "warn", "alert", "risk")):
        draw.polygon([(mid, p), (q, q), (p, q)], outline=color, width=w)
        draw.line([(mid, s * 0.38), (mid, s * 0.58)], fill=color, width=w)
        r = w * 0.6
        draw.ellipse([mid - r, s * 0.68 - r, mid + r, s * 0.68 + r], fill=color)
        return

    if any(k in kind for k in ("coin", "money", "cost", "revenue")):
        draw.ellipse([p, p, q, q], outline=color, width=w)
        draw.line([(mid, s * 0.30), (mid, s * 0.70)], fill=color, width=w)
        draw.line([(s * 0.38, s * 0.42), (s * 0.62, s * 0.42)], fill=color, width=w)
        draw.line([(s * 0.38, s * 0.58), (s * 0.62, s * 0.58)], fill=color, width=w)
        return

    # Default crisp 5-point star / spark
    pts = []
    for i in range(10):
        ang = math.radians(i * 36 - 90)
        rad = s * (0.34 if i % 2 == 0 else 0.15)
        pts.append((mid + math.cos(ang) * rad, mid + math.sin(ang) * rad))
    draw.polygon(pts, fill=color)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--icon", required=True)
    parser.add_argument("--color", default="FFFFFF")
    parser.add_argument("--size", type=int, default=256)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    px = max(256, args.size)
    scale = 4
    s = px * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw_icon(normalize_key(args.icon), draw, s, hex_to_rgba(args.color))

    out = img.resize((px, px), Image.Resampling.LANCZOS)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    out.save(args.out, format="PNG")


if __name__ == "__main__":
    main()
