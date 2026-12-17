"""Draw the BGPlayer logo and write every place it is used.

    python tools/make_logo.py [/path/to/bold-font.ttf]

Writes:
  app/icon-v2.png        512x512 app icon (webOS / Tizen / listings take their sizes from it)
  app/images/logo.png    512x512 mark shown on the welcome screen and in the sidebar
  landing/img/logo.svg, landing/img/logo-light.svg   the website's logo and favicon
"""
import os, sys

from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SIZE = 1024
FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
]


def find_font():
    if len(sys.argv) > 1 and os.path.exists(sys.argv[1]):
        return sys.argv[1]
    for p in FONT_CANDIDATES:
        if os.path.exists(p):
            return p
    raise SystemExit("No bold font found. Pass one: python tools/make_logo.py /path/to/font.ttf")


def lerp(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(len(a)))


def gradient(size, c1, c2, diagonal=True):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2.0 * (size - 1)) if diagonal else y / float(size - 1)
            px[x, y] = lerp(c1, c2, t)
    return img


def draw_logo(font_path):
    # background gradient inside a rounded square
    bg = gradient(SIZE, (48, 29, 128), (7, 10, 24))
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=224, fill=255)
    out = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    out.paste(bg, (0, 0), mask)

    d = ImageDraw.Draw(out)
    # thin inner ring
    ring = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    ImageDraw.Draw(ring).rounded_rectangle((62, 62, SIZE - 63, SIZE - 63), radius=172, outline=(255, 255, 255, 40), width=12)
    out = Image.alpha_composite(out, ring)
    d = ImageDraw.Draw(out)

    # "BG"
    font = ImageFont.truetype(font_path, 420)
    text = "BG"
    box = d.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    tx = (SIZE - tw) // 2 - box[0]
    ty = 150 - box[1]
    d.text((tx, ty), text, font=font, fill=(255, 255, 255, 255))

    # play triangle in a warm gradient under the letters
    tri = gradient(SIZE, (255, 176, 46), (255, 59, 59))
    tmask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(tmask).polygon([(418, 590), (640, 700), (418, 810)], fill=255)
    out.paste(tri, (0, 0), tmask)

    return out


SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#301d80"/><stop offset="1" stop-color="#070a18"/>
    </linearGradient>
    <linearGradient id="play" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#ffb02e"/><stop offset="1" stop-color="#ff3b3b"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <rect x="31" y="31" width="450" height="450" rx="86" fill="none" stroke="#ffffff" stroke-opacity=".16" stroke-width="6"/>
  <text x="256" y="246" text-anchor="middle" font-family="Poppins, 'Arial Black', Arial, sans-serif" font-weight="900" font-size="210" letter-spacing="-4" fill="#ffffff">BG</text>
  <path d="M209 295 L320 350 L209 405 Z" fill="url(#play)"/>
</svg>
"""


def main():
    font_path = find_font()
    logo = draw_logo(font_path).resize((512, 512), Image.LANCZOS)
    icon = os.path.join(ROOT, "app", "icon-v2.png")
    logo_png = os.path.join(ROOT, "app", "images", "logo.png")
    logo.save(icon)
    logo.save(logo_png)
    print("wrote", os.path.relpath(icon, ROOT), "and", os.path.relpath(logo_png, ROOT))
    for name in ("logo.svg", "logo-light.svg"):
        p = os.path.join(ROOT, "landing", "img", name)
        if os.path.isdir(os.path.dirname(p)):
            open(p, "w", encoding="utf-8").write(SVG)
            print("wrote", os.path.relpath(p, ROOT))


if __name__ == "__main__":
    main()
