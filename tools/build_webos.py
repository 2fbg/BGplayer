"""Build the LG webOS package (.ipk) from the shared app, for any OS (Linux, macOS, Windows).

    python tools/build_webos.py [--skip-icons] [--out dist]

Steps (same as tools/build_webos.ps1, without PowerShell or ffmpeg):
 1. stage app/ + platforms/webos/appinfo.json in build/webos/com.mdluex.iptv
 2. tools/webos_prepare.py: drop Samsung's webapis.js and flatten CSS variables for old LG engines
 3. version from app/config.xml -> appinfo.json
 4. icons from app/icon-v2.png (Pillow): webos-icon.png 80x80, webos-largeIcon.png 130x130, webos-bg.png 1920x1080
 5. validate appinfo.json (id, SemVer, icon files, sizes)
 6. tools/pack_ipk.py: reproducible .ipk (fixed timestamp 1735689600)
 7. tools/make_store_listings.py: manifest + docs/lg/apps.json with the exact ipkUrl / ipkHash.sha256
"""
import json, os, re, shutil, subprocess, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP_ID = "com.mdluex.iptv"
SEMVER = re.compile(r"^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$")


def read_version():
    cfg = open(os.path.join(ROOT, "app", "config.xml"), encoding="utf-8").read()
    m = re.search(r'<widget[^>]*\sversion="([^"]+)"', cfg)
    if not m:
        raise SystemExit("version missing in app/config.xml")
    return m.group(1)


def make_icons(stage):
    from PIL import Image
    icon = Image.open(os.path.join(ROOT, "app", "icon-v2.png")).convert("RGBA")
    icon.resize((80, 80), Image.LANCZOS).save(os.path.join(stage, "webos-icon.png"))
    icon.resize((130, 130), Image.LANCZOS).save(os.path.join(stage, "webos-largeIcon.png"))
    bg = Image.new("RGB", (1920, 1080), (0x0A, 0x0A, 0x0C))
    big = icon.resize((360, 360), Image.LANCZOS)
    bg.paste(big, ((1920 - 360) // 2, (1080 - 360) // 2), big)
    bg.save(os.path.join(stage, "webos-bg.png"))


def validate(stage, version):
    info = json.load(open(os.path.join(stage, "appinfo.json"), encoding="utf-8"))
    errors = []
    if info.get("id") != APP_ID:
        errors.append("appinfo id must be " + APP_ID)
    if info.get("version") != version or not SEMVER.match(str(info.get("version", ""))):
        errors.append("appinfo version %r must equal SemVer %r" % (info.get("version"), version))
    sizes = {"webos-icon.png": (80, 80), "webos-largeIcon.png": (130, 130), "webos-bg.png": (1920, 1080)}
    for name, want in sizes.items():
        path = os.path.join(stage, name)
        if not os.path.exists(path):
            errors.append("missing " + name)
            continue
        if not open(path, "rb").read(8).startswith(b"\x89PNG\r\n\x1a\n"):
            errors.append(name + " is not a PNG")
            continue
        try:
            from PIL import Image
            got = Image.open(path).size
            if got != want:
                errors.append("%s is %sx%s, expected %sx%s" % (name, got[0], got[1], want[0], want[1]))
        except ImportError:
            pass  # Pillow not installed: contents checked by the packer test instead
    if info.get("main") not in ("index.html",):
        errors.append("appinfo main must be index.html")
    if errors:
        raise SystemExit("appinfo validation failed: " + "; ".join(errors))
    return info


def main(argv):
    skip_icons = "--skip-icons" in argv
    out_dir = os.path.join(ROOT, "dist")
    if "--out" in argv:
        out_dir = os.path.abspath(argv[argv.index("--out") + 1])
    stage = os.path.join(ROOT, "build", "webos", APP_ID)
    if os.path.isdir(stage):
        shutil.rmtree(stage)
    shutil.copytree(os.path.join(ROOT, "app"), stage, ignore=shutil.ignore_patterns(
        "config.xml", ".buildResult", ".sign", "*.wgt", "*.map"))
    shutil.copyfile(os.path.join(ROOT, "platforms", "webos", "appinfo.json"), os.path.join(stage, "appinfo.json"))

    subprocess.check_call([sys.executable, "-I", os.path.join(ROOT, "tools", "webos_prepare.py"), stage])

    version = read_version()
    info_path = os.path.join(stage, "appinfo.json")
    info = json.load(open(info_path, encoding="utf-8"))
    info["version"] = version
    json.dump(info, open(info_path, "w", encoding="ascii"), indent=2)

    if not skip_icons:
        make_icons(stage)
    validate(stage, version)

    subprocess.check_call([sys.executable, "-I", os.path.join(ROOT, "tools", "pack_ipk.py"), stage, out_dir])

    # release-style copy (the name the installers and the Homebrew manifest use) + listings
    ipk = os.path.join(out_dir, "%s_%s_all.ipk" % (APP_ID, version))
    release = os.path.join(out_dir, "MdluexIPTV-v%s-lg-webos.ipk" % version)
    shutil.copyfile(ipk, release)
    subprocess.check_call([sys.executable, os.path.join(ROOT, "tools", "make_store_listings.py")])
    print("IPK:", ipk)
    print("Release copy:", release)


if __name__ == "__main__":
    main(sys.argv[1:])
