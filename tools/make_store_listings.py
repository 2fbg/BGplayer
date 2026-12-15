"""Make the listing files that let community installers find the app.

    python tools/make_store_listings.py

Writes:
  dist/com.mdluex.iptv.manifest.json   LG Homebrew Channel app manifest
  docs/lg/apps.json, docs/lg/icon.png   Homebrew Channel repository
Reads the .ipk built by tools/build_webos.py (build/webos/com.mdluex.iptv is the staged folder).
The ipkHash.sha256 and ipkSize are computed from the .ipk file that was just built.
"""
import hashlib, json, os, re, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "2fbg/BGPlayer"
PAGES = "https://2fbg.github.io/BGPlayer"
APP_ID = "com.mdluex.iptv"


def main():
    cfg = open(os.path.join(ROOT, "app", "config.xml"), encoding="utf-8").read()
    version = re.search(r'<widget[^>]*\sversion="([\d.]+)"', cfg).group(1)
    tag = "v" + version
    candidates = [
        os.path.join(ROOT, "dist", f"MdluexIPTV-v{version}-lg-webos.ipk"),
        os.path.join(ROOT, "dist", f"{APP_ID}_{version}_all.ipk"),
    ]
    ipk = next((p for p in candidates if os.path.exists(p)), None)
    if not ipk:
        raise SystemExit("No .ipk for version %s in dist/. Run tools/build_webos.py first." % version)
    ipk_name = f"MdluexIPTV-v{version}-lg-webos.ipk"
    data = open(ipk, "rb").read()
    sha = hashlib.sha256(data).hexdigest()
    release = f"https://github.com/{REPO}/releases/download/{tag}"

    manifest = {
        "id": APP_ID,
        "version": version,
        "type": "web",
        "title": "Mdluex IPTV",
        "appDescription": "IPTV player for Xtream Codes servers",
        "iconUri": f"{PAGES}/lg/icon.png",
        "sourceUrl": f"https://github.com/{REPO}",
        "rootRequired": False,
        "ipkUrl": f"{release}/{ipk_name}",
        "ipkHash": {"sha256": sha},
        "ipkSize": len(data),
    }
    out = os.path.join(ROOT, "dist", f"{APP_ID}.manifest.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    lg = os.path.join(ROOT, "docs", "lg")
    os.makedirs(lg, exist_ok=True)
    big_icon = os.path.join(ROOT, "build", "webos", APP_ID, "webos-largeIcon.png")
    if os.path.exists(big_icon):
        shutil.copyfile(big_icon, os.path.join(lg, "icon.png"))
    repo = {
        "paging": {"page": 1, "count": 1, "maxPage": 1, "itemsTotal": 1, "prevUrl": None, "nextUrl": None},
        "packages": [{
            "id": APP_ID,
            "title": "Mdluex IPTV",
            "iconUri": f"{PAGES}/lg/icon.png",
            "manifestUrl": f"{release}/{APP_ID}.manifest.json",
            "manifest": manifest,
            "pool": "non-free",
            "shortDescription": "Netflix-style IPTV player for your own Xtream Codes subscription, plus the "
                                "Mdluex Industries YouTube channel. Contains no channels. Personal use only.",
            "requirements": {"webosRelease": ">=6.0"},
        }],
    }
    # also under the common typo "apps.jason", so a mistyped address in the Homebrew Channel still works
    for name in ("apps.json", "apps.jason"):
        with open(os.path.join(lg, name), "w", encoding="utf-8") as f:
            json.dump(repo, f, indent=2)
    print("Wrote", out, "and docs/lg/apps.json for", tag, "sha256", sha)


if __name__ == "__main__":
    main()
