"""一次性脚本：生成扩展所需的 16/48/128 三档下载箭头 PNG 图标。
设计：圆角矩形蓝色 (#2c84e6) 背景 + 中央白色下箭头（竖线 + 倒三角）。
依赖：Pillow（已验证 12.0.0 可用）。
用法：python scripts/make-icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw

BLUE = (44, 132, 230, 255)
WHITE = (255, 255, 255, 255)
TRANSPARENT = (0, 0, 0, 0)

SIZES = (16, 48, 128)
OUT_DIR = Path(__file__).resolve().parent.parent / "icons"


def render(size: int) -> Image.Image:
    # 4x super-sample for smooth edges, then downscale
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), TRANSPARENT)
    draw = ImageDraw.Draw(img)

    radius = int(s * 0.22)
    draw.rounded_rectangle((0, 0, s - 1, s - 1), radius=radius, fill=BLUE)

    # 下载箭头：竖线 + 倒三角，中央对齐
    cx = s / 2
    stem_w = s * 0.16
    stem_top = s * 0.22
    stem_bottom = s * 0.58
    draw.rectangle(
        (cx - stem_w / 2, stem_top, cx + stem_w / 2, stem_bottom),
        fill=WHITE,
    )
    tri_half = s * 0.28
    tri_top = s * 0.5
    tri_bottom = s * 0.78
    draw.polygon(
        [
            (cx - tri_half, tri_top),
            (cx + tri_half, tri_top),
            (cx, tri_bottom),
        ],
        fill=WHITE,
    )

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        out = OUT_DIR / f"icon-{size}.png"
        render(size).save(out, "PNG")
        print(f"wrote {out}")

    svg_path = OUT_DIR / "icon.svg"
    svg_path.write_text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">'
        '<rect x="0" y="0" width="128" height="128" rx="28" ry="28" fill="#2c84e6"/>'
        '<rect x="53.76" y="28.16" width="20.48" height="46.08" fill="#ffffff"/>'
        '<polygon points="28.16,64 99.84,64 64,99.84" fill="#ffffff"/>'
        "</svg>\n",
        encoding="utf-8",
    )
    print(f"wrote {svg_path}")


if __name__ == "__main__":
    main()
