"""Draws the "Mdluex Quran" shortcut icons for every platform (run again after changing the design):
   app/quran-icon.png (512) and installer/quran-app/icon.png (Samsung companion app), app/quran-icon-130.png and
   -80.png (LG launch point), Android ic_quran (launcher) and banner_quran (Android TV tile), Windows quran.ico.

   The design ("Open mushaf mark", chosen on the Claude Design canvas "Mdluex Quran icon"): a bold open mushaf in
   cream on Mdluex red, with a gold rub el hizb star above it like a light. Every shape is drawn here. The TV banner
   adds the name, in the Madani mushaf font (KFGQPC Hafs). HTML rendered by Microsoft Edge, sized with Pillow.
       python tools/make_quran_icons.py            -> all files
       python tools/make_quran_icons.py preview    -> dist/quran-icon-preview.png only"""
import base64, os, subprocess, sys, tempfile
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
FONT = base64.b64encode(open(os.path.join(ROOT, "app/fonts/UthmanicHafs_V22.woff2"), "rb").read()).decode()

BG = "linear-gradient(160deg, #e01b22 0%, #b10f15 55%, #7c090d 100%)"
# the mark on a 512 grid (same drawing as the canvas)
MARK = """<svg xmlns="http://www.w3.org/2000/svg" width="{S}" height="{S}" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="pg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fffaf0"/><stop offset="1" stop-color="#f3e2c0"/></linearGradient>
    <linearGradient id="au" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff0c2"/><stop offset=".5" stop-color="#ebc46b"/><stop offset="1" stop-color="#c58f2c"/></linearGradient>
  </defs>
  <g transform="translate(256 132)">
    <rect x="-40" y="-40" width="80" height="80" rx="6" fill="url(#au)"/>
    <rect x="-40" y="-40" width="80" height="80" rx="6" fill="url(#au)" transform="rotate(45)"/>
    <circle r="17" fill="#b10f15"/>
  </g>
  <path d="M256 418 C214 386 156 376 98 386 L98 236 C156 226 214 236 256 270 Z" fill="url(#pg)"/>
  <path d="M256 418 C298 386 356 376 414 386 L414 236 C356 226 298 236 256 270 Z" fill="url(#pg)"/>
  <path d="M256 418 C214 386 156 376 98 386" fill="none" stroke="#7c090d" stroke-opacity=".25" stroke-width="6"/>
  <path d="M256 418 C298 386 356 376 414 386" fill="none" stroke="#7c090d" stroke-opacity=".25" stroke-width="6"/>
  <g stroke="#b10f15" stroke-width="9" stroke-linecap="round" fill="none" opacity=".85">
    <path d="M128 274 C166 268 200 272 230 288"/><path d="M128 304 C166 298 200 302 230 318"/><path d="M128 334 C166 328 200 332 230 348"/>
    <path d="M282 288 C312 272 346 268 384 274"/><path d="M282 318 C312 302 346 298 384 304"/><path d="M282 348 C312 332 346 328 384 334"/>
  </g>
</svg>"""

SQUARE = """<!doctype html><meta charset=utf-8><style>html,body{margin:0;width:1024px;height:1024px;overflow:hidden;background:%s}</style>%s""" % (BG, MARK.format(S=1024))

BANNER = """<!doctype html><meta charset=utf-8><style>
@font-face { font-family: Q; src: url(data:font/woff2;base64,%s) format("woff2"); }
html, body { margin: 0; width: 1280px; height: 720px; overflow: hidden; background: %s; }
body { display: flex; align-items: center; justify-content: center; gap: 20px; padding-right: 30px; box-sizing: border-box; }
.t { display: flex; flex-direction: column; align-items: center; }
.q { font-family: Q, serif; direction: rtl; font-size: 140px; line-height: 1.45; color: #fdf1d6; white-space: nowrap; text-shadow: 0 6px 18px rgba(60,0,0,.45); }
.q span { color: #f2cf7c; }
.en { font: 700 66px 'Segoe UI', Arial, sans-serif; color: #fff; letter-spacing: 1px; white-space: nowrap; margin-top: -10px; }
</style>%s<div class=t><div class=q>ٱلۡقُرۡءَانُ <span>ٱلۡكَرِيمُ</span></div><div class=en>Mdluex Quran</div></div>""" % (FONT, BG, MARK.format(S=560))


def shot(html, w, h):
    d = tempfile.mkdtemp()
    page, out = os.path.join(d, "p.html"), os.path.join(d, "p.png")
    open(page, "w", encoding="utf-8").write(html)
    subprocess.run([EDGE, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
                    "--window-size=%d,%d" % (w, h), "--virtual-time-budget=3000", "--screenshot=" + out, "file:///" + page.replace("\\", "/")],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    return Image.open(out).convert("RGBA").crop((0, 0, w, h))


def rounded(img, radius_share=112 / 512):
    """the same square with app-icon corners (transparent outside): for the Windows shortcut"""
    m = Image.new("L", img.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, img.size[0] - 1, img.size[1] - 1), int(img.size[0] * radius_share), fill=255)
    out = img.copy()
    out.putalpha(m)
    return out


def save(img, rel, size):
    p = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    img.resize(size, Image.LANCZOS).save(p, optimize=True)
    print("wrote", rel)


sq = shot(SQUARE, 1024, 1024)
banner = shot(BANNER, 1280, 720)
if sys.argv[1:] == ["preview"]:
    sheet = Image.new("RGBA", (512 + 20 + 640, 512), (24, 24, 28, 255))
    sheet.paste(rounded(sq).resize((512, 512), Image.LANCZOS), (0, 0), rounded(sq).resize((512, 512), Image.LANCZOS))
    sheet.paste(banner.resize((640, 360), Image.LANCZOS), (532, 0))
    x = 532
    for n in (130, 96, 64, 48, 32):
        small = rounded(sq).resize((n, n), Image.LANCZOS)
        sheet.paste(small, (x, 372 + (130 - n) // 2), small)
        x += n + 18
    save(sheet, "dist/quran-icon-preview.png", sheet.size)
    sys.exit(0)
save(sq, "app/quran-icon.png", (512, 512))
save(sq, "installer/quran-app/icon.png", (512, 512))   # the Samsung "Mdluex Quran" companion app
save(sq, "app/quran-icon-130.png", (130, 130))
save(sq, "app/quran-icon-80.png", (80, 80))
res = "platforms/android/app/src/main/res/"
save(sq, res + "mipmap-xxxhdpi/ic_quran.png", (192, 192))
save(banner, res + "drawable-xhdpi/banner_quran.png", (320, 180))
ico = os.path.join(ROOT, "platforms/windows/assets/quran.ico")
rounded(sq).resize((256, 256), Image.LANCZOS).save(ico, sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("wrote platforms/windows/assets/quran.ico")
