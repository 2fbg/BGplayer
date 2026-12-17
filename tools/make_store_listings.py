"""Make the listing files that let community installers find the app.

    python tools/make_store_listings.py

Writes:
  dist/com.bgplayer.app.manifest.json   LG Homebrew Channel app manifest
  docs/lg/apps.json, docs/lg/apps.jason, docs/lg/icon.png   Homebrew Channel repository
  docs/lg/com.bgplayer.app.manifest.json, docs/lg/BGPlayer-v<version>-lg-webos.ipk
Reads the .ipk built by tools/build_webos.py (build/webos/com.bgplayer.app is the staged folder).
The ipkHash.sha256 and ipkSize are computed from the .ipk file that was just built.
All URLs point to GitHub Pages, so the Homebrew Channel can install without a release asset.
"""
import hashlib, json, os, re, shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = "2fbg/BGplayer"
PAGES = "https://2fbg.github.io/BGplayer"
APP_ID = "com.bgplayer.app"


def main():
    cfg = open(os.path.join(ROOT, "app", "config.xml"), encoding="utf-8").read()
    version = re.search(r'<widget[^>]*\sversion="([\d.]+)"', cfg).group(1)
    tag = "v" + version
    ipk_name = f"BGPlayer-v{version}-lg-webos.ipk"
    candidates = [
        os.path.join(ROOT, "dist", ipk_name),
        os.path.join(ROOT, "dist", f"{APP_ID}_{version}_all.ipk"),
    ]
    ipk = next((p for p in candidates if os.path.exists(p)), None)
    if not ipk:
        raise SystemExit("No .ipk for version %s in dist/. Run tools/build_webos.py first." % version)
    data = open(ipk, "rb").read()
    sha = hashlib.sha256(data).hexdigest()
    lg = os.path.join(ROOT, "docs", "lg")
    os.makedirs(lg, exist_ok=True)
    manifest_name = f"{APP_ID}.manifest.json"
    base = f"{PAGES}/lg"

    manifest = {
        "id": APP_ID,
        "version": version,
        "type": "web",
        "title": "BGPlayer",
        "appDescription": "IPTV player for Xtream Codes servers",
        "iconUri": f"{base}/icon.png",
        "sourceUrl": f"https://github.com/{REPO}",
        "rootRequired": False,
        "ipkUrl": f"{base}/{ipk_name}",
        "ipkHash": {"sha256": sha},
        "ipkSize": len(data),
    }
    out = os.path.join(ROOT, "dist", manifest_name)
    for path in (out, os.path.join(lg, manifest_name)):
        with open(path, "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)

    # the .ipk lives next to apps.json so the Homebrew Channel installs it straight from Pages
    shutil.copyfile(ipk, os.path.join(lg, ipk_name))
    # drop old ipk files of other versions
    for name in os.listdir(lg):
        if name.endswith(".ipk") and name != ipk_name:
            os.remove(os.path.join(lg, name))

    big_icon = os.path.join(ROOT, "build", "webos", APP_ID, "webos-largeIcon.png")
    if os.path.exists(big_icon):
        shutil.copyfile(big_icon, os.path.join(lg, "icon.png"))
    repo = {
        "paging": {"page": 1, "count": 1, "maxPage": 1, "itemsTotal": 1, "prevUrl": None, "nextUrl": None},
        "packages": [{
            "id": APP_ID,
            "title": "BGPlayer",
            "iconUri": f"{base}/icon.png",
            "manifestUrl": f"{base}/{manifest_name}",
            "manifest": manifest,
            "pool": "non-free",
            "shortDescription": "Netflix-style IPTV player for your own Xtream Codes subscription. Contains no channels. Personal use only.",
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
