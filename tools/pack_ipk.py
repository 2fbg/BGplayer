"""Pack a webOS app folder into an .ipk (the same layout LG's ares-package produces), no LG tools needed.

Usage: python tools/pack_ipk.py <app folder with appinfo.json> <output folder>

.ipk = "ar" archive: debian-binary, control.tar.gz, data.tar.gz
data:  usr/palm/applications/<id>/...  +  usr/palm/packages/<id>/packageinfo.json

Reproducible: every timestamp is the fixed value 1735689600 (2025-01-01T00:00:00Z), never 0 (1969-12-31),
because LG's pkgverifier rejects an .ipk with mtime 0 with "-5: ipk verified failed".
Raw sources and test files are excluded from the bundle.
"""
import io, json, os, sys, tarfile

FIXED_MTIME = 1735689600  # 2025-01-01T00:00:00Z, positive on purpose (webOS pkgverifier)
EXCLUDE_DIRS = {"tests", "test", "__pycache__", ".git", ".github", "node_modules", "docs", "tools"}
EXCLUDE_FILES = {"config.xml", ".buildResult", ".sign", ".project", ".tproject", "author-signature.xml"}
EXCLUDE_EXT = (".wgt", ".ipk", ".map", ".md", ".py", ".ps1", ".pyc")


def is_excluded(rel):
    parts = rel.replace("\\", "/").split("/")
    if any(p in EXCLUDE_DIRS or p.startswith(".") for p in parts[:-1]):
        return True
    name = parts[-1]
    if name in EXCLUDE_FILES or name.startswith("."):
        return True
    if name.lower().endswith(EXCLUDE_EXT):
        return True
    return False


def tar_gz(entries):
    """entries: list of (archive name, bytes or None for a directory). Gzip header mtime is fixed too."""
    import gzip
    buf = io.BytesIO()
    gz = gzip.GzipFile(filename="", mode="wb", fileobj=buf, mtime=FIXED_MTIME, compresslevel=9)
    with tarfile.open(fileobj=gz, mode="w", format=tarfile.GNU_FORMAT) as t:
        for name, data in entries:
            info = tarfile.TarInfo(name)
            info.mtime = FIXED_MTIME
            info.uid = info.gid = 0
            info.uname = info.gname = "root"
            if data is None:
                info.type = tarfile.DIRTYPE
                info.mode = 0o755
                t.addfile(info)
            else:
                info.size = len(data)
                info.mode = 0o644
                t.addfile(info, io.BytesIO(data))
    gz.close()
    return buf.getvalue()


def ar(members):
    out = io.BytesIO()
    out.write(b"!<arch>\n")
    for name, data in members:
        hdr = f"{name + '/':<16}{FIXED_MTIME:<12}{0:<6}{0:<6}{'100644':<8}{len(data):<10}`\n"
        out.write(hdr.encode("ascii"))
        out.write(data)
        if len(data) % 2:
            out.write(b"\n")
    return out.getvalue()


def build(src, dest):
    info = json.load(open(os.path.join(src, "appinfo.json"), encoding="utf-8"))
    app_id, version = info["id"], info["version"]
    base = f"usr/palm/applications/{app_id}"
    # member names without a leading "./" (what ares-package writes and what installers/checkers look up)
    entries = [("usr", None), ("usr/palm", None), ("usr/palm/applications", None), (base, None)]
    size = 0
    files = 0
    for root, dirs, names in os.walk(src):
        dirs.sort()
        rel_dir = os.path.relpath(root, src).replace("\\", "/")
        if rel_dir == ".":
            rel_dir = ""
        dirs[:] = [d for d in dirs if not is_excluded(f"{rel_dir}/{d}" if rel_dir else d)]
        if rel_dir:
            entries.append((f"{base}/{rel_dir}", None))
        for f in sorted(names):
            rel = f"{rel_dir}/{f}" if rel_dir else f
            if is_excluded(rel):
                continue
            data = open(os.path.join(root, f), "rb").read()
            size += len(data)
            files += 1
            entries.append((f"{base}/{rel}", data))
    pkginfo = {"app": app_id, "id": app_id, "loc_name": info.get("title", app_id), "package_format_version": 2,
               "vendor": info.get("vendor", ""), "version": version}
    entries += [("usr/palm/packages", None), (f"usr/palm/packages/{app_id}", None),
                (f"usr/palm/packages/{app_id}/packageinfo.json", json.dumps(pkginfo, indent=2).encode())]
    control = (f"Package: {app_id}\nVersion: {version}\nSection: misc\nPriority: optional\nArchitecture: all\n"
               f"Installed-Size: {max(1, size // 1024)}\nMaintainer: {info.get('vendor', 'N/A')}\n"
               f"Description: {info.get('title', app_id)}\nwebOS-Package-Format-Version: 2\n"
               f"webOS-Packager-Version: x.y.x\n")
    ipk = ar([("debian-binary", b"2.0\n"),
              ("control.tar.gz", tar_gz([("control", control.encode())])),
              ("data.tar.gz", tar_gz(entries))])
    os.makedirs(dest, exist_ok=True)
    path = os.path.join(dest, f"{app_id}_{version}_all.ipk")
    with open(path, "wb") as fh:
        fh.write(ipk)
    print(f"Built {path} ({len(ipk) // 1024} KB, {files} files)")
    return path


def main(src, dest):
    return build(src, dest)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
