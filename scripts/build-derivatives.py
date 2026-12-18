#!/usr/bin/env python3
"""Generate web renditions for VIS assets and record them as derived assets.

Why this exists. `asset_derivative` had 0 rows while `asset` had 10,331, so no
surface could browse the library: a grid of 10,331 originals is a list of
filenames with a multi-second load per tile. Every serious DAM generates
renditions on ingest and treats the original as immutable. This is that step.

Why Python in a Node repo: node:sqlite is still experimental, and this is a data
pipeline against a 389 MB SQLite file. sqlite3 in the stdlib is the reliable
tool. The repo's .mjs scripts stay untouched.

Design rules, each learned from this estate's own failures:
  - Honest about missing bytes. 8,601 of 10,331 assets have no live file. They
    are skipped and counted, never silently treated as done.
  - Idempotent. A rendition that exists and matches is not regenerated.
  - Derivatives are first-class: a real asset row, a version row with sha256 and
    dimensions, a location row, and an asset_derivative link. Not a file in a
    folder with a comment.
  - ffmpeg only. No ImageMagick, no PIL, no sharp on this machine.
  - Never touches the original.

Usage:
    python scripts/build-derivatives.py --limit 10 --dry-run
    python scripts/build-derivatives.py --limit 10
    python scripts/build-derivatives.py                # full run
"""
import argparse
import hashlib
import json
import pathlib
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timezone

ROOT = pathlib.Path(__file__).resolve().parents[1]
DB = ROOT / "data" / "vis.sqlite"
OUT = ROOT / "data" / "derivatives"

IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".bmp", ".tif", ".tiff"}

# name -> (max edge px, quality)
SIZES = {
    "thumb-256": (256, 78),
    "preview-1024": (1024, 82),
}


def now():
    return datetime.now(timezone.utc).isoformat()


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def probe_dims(path):
    """Width/height via ffprobe, because the schema wants them and a viewer
    needs them to reserve layout space before the image loads."""
    try:
        p = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path)],
            capture_output=True, text=True, timeout=30)
        if p.returncode != 0:
            return None, None
        parts = p.stdout.strip().split(",")
        return int(parts[0]), int(parts[1])
    except Exception:
        return None, None


def render(src, dst, max_edge, quality):
    dst.parent.mkdir(parents=True, exist_ok=True)
    # Fit inside a max_edge square, not just cap the width. A very tall image
    # (long screenshot, infographic) keeps an enormous height when only the
    # width is scaled, and libwebp refuses anything past 16383 px:
    #   "Picture size is too large. Max is 16383x16383"
    # force_original_aspect_ratio=decrease means neither edge can exceed the box.
    vf = (f"scale='min(iw,{max_edge})':'min(ih,{max_edge})':"
          f"force_original_aspect_ratio=decrease:flags=lanczos")
    p = subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(src), "-vf", vf,
         "-frames:v", "1", "-c:v", "libwebp", "-quality", str(quality), str(dst)],
        capture_output=True, text=True, timeout=180)
    return p.returncode == 0, (p.stderr or "")[:200]


def working_set(conn, limit):
    """Assets with a live primary file that is a real image.

    Excludes category='derivative'. Renditions are .webp, which is in IMAGE_EXT,
    so without this filter the second run treats its own output as source and
    renders renditions of renditions. Measured 2026-11-30: the first run made 925
    renditions, the second found 1,226 sources and made 1,527 more. Left alone
    that grows without bound.
    """
    rows = conn.execute("""
        select a.asset_id, a.title, a.source_hash, l.absolute_path
        from asset a
        join asset_location l on l.asset_id = a.asset_id
        where l.is_primary = 1 and l.exists_now = 1 and l.absolute_path is not null
          and (a.category is null or a.category != 'derivative')
        order by a.asset_id
    """).fetchall()
    out = []
    for asset_id, title, source_hash, path in rows:
        if pathlib.Path(path).suffix.lower() not in IMAGE_EXT:
            continue
        # exists_now is stale for a large share of rows: measured 2026-11-30,
        # 1,181 of 1,644 claimed-live image primaries were gone. Stat, do not
        # trust the flag, or the run reports success for files it never made.
        if not pathlib.Path(path).is_file():
            continue
        out.append((asset_id, title, source_hash, path))
        if limit and len(out) >= limit:
            break
    return out


def reconcile(conn):
    """Re-stat every location and correct exists_now. The flag was wrong on 72%
    of the rows it marked live, which is the difference between a library and a
    wall of broken tiles."""
    rows = conn.execute(
        "select location_id, absolute_path, exists_now from asset_location "
        "where absolute_path is not null").fetchall()
    flipped_live = flipped_dead = unchanged = 0
    for loc_id, path, flag in rows:
        real = 1 if pathlib.Path(path).is_file() else 0
        if real == flag:
            unchanged += 1
            continue
        conn.execute("update asset_location set exists_now = ? where location_id = ?",
                     (real, loc_id))
        if real:
            flipped_live += 1
        else:
            flipped_dead += 1
    conn.commit()
    print(f"reconcile: {len(rows)} locations  "
          f"now-live={flipped_live}  now-dead={flipped_dead}  unchanged={unchanged}")
    return flipped_live + flipped_dead


def already(conn, asset_id, size_name):
    return conn.execute("""
        select 1 from asset_derivative d
        join asset a on a.asset_id = d.derived_asset_id
        where d.source_asset_id = ? and a.title = ?
        limit 1
    """, (asset_id, size_name)).fetchone() is not None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--only", default="", help="one size name, for testing")
    ap.add_argument("--reconcile", action="store_true",
                    help="re-stat every location and correct exists_now, then exit")
    args = ap.parse_args()

    if not DB.exists():
        print("no database at", DB)
        return 1

    if args.reconcile:
        conn = sqlite3.connect(str(DB))
        conn.row_factory = sqlite3.Row
        reconcile(conn)
        return 0

    sizes = {k: v for k, v in SIZES.items()
             if not args.only or k == args.only}

    conn = sqlite3.connect(str(DB))
    conn.row_factory = sqlite3.Row
    todo = working_set(conn, args.limit)

    print(f"working set: {len(todo)} image assets with a live primary")
    print(f"sizes      : {', '.join(sizes)}")
    print(f"output     : {OUT}")
    if args.dry_run:
        print("\ndry run. first 5:")
        for a in todo[:5]:
            print("  ", a[0][:18], a[3][:90])
        return 0

    made = skipped = failed = 0
    t0 = time.time()
    for i, (asset_id, title, source_hash, path) in enumerate(todo, 1):
        src = pathlib.Path(path)
        if not src.exists():
            skipped += 1
            continue
        for size_name, (edge, q) in sizes.items():
            if already(conn, asset_id, size_name):
                skipped += 1
                continue
            dst = OUT / asset_id / f"{size_name}.webp"
            ok, err = render(src, dst, edge, q)
            if not ok or not dst.exists() or dst.stat().st_size == 0:
                failed += 1
                print(f"  FAIL {asset_id[:14]} {size_name}: {err}")
                continue

            dhash = sha256_file(dst)
            w, h = probe_dims(dst)
            derived_id = f"drv_{asset_id}_{size_name}"
            version_id = f"ver_{derived_id}"
            loc_id = f"loc_{derived_id}"
            ts = now()
            transform = json.dumps({
                "operation": "webp_resize", "max_edge": edge, "quality": q,
                "source_asset_id": asset_id, "engine": "ffmpeg",
            })
            try:
                conn.execute(
                    "insert or replace into asset "
                    "(asset_id, media_type, title, primary_path, source_hash, category,"
                    " mood, tags_json, rights_status, approval_status, first_seen_at, last_seen_at)"
                    " values (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (derived_id, "image", size_name, str(dst), dhash, "derivative",
                     None, "[]", "generated-owned", "auto", ts, ts))
                conn.execute(
                    "insert or replace into asset_version "
                    "(version_id, asset_id, sha256, media_type, mime_type, extension,"
                    " byte_size, width, height, duration_seconds, created_at, metadata_json)"
                    " values (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (version_id, derived_id, dhash, "image", "image/webp", ".webp",
                     dst.stat().st_size, w, h, None, ts,
                     json.dumps({"derived_from": asset_id, "size": size_name})))
                conn.execute(
                    "insert or replace into asset_location "
                    "(location_id, asset_id, version_id, root, absolute_path, relative_path,"
                    " public_path, repo, storage_kind, provider, provider_id, is_primary,"
                    " seen_at, exists_now)"
                    " values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (loc_id, derived_id, version_id, str(OUT), str(dst),
                     str(dst.relative_to(ROOT)), None, "visual-intelligence",
                     "local", "local", None, 1, ts, 1))
                conn.execute(
                    "insert or replace into asset_derivative "
                    "(derivative_id, source_asset_id, derived_asset_id, transform_json, created_at)"
                    " values (?,?,?,?,?)",
                    (f"der_{derived_id}", asset_id, derived_id, transform, ts))
                conn.commit()
                made += 1
            except sqlite3.Error as e:
                failed += 1
                print(f"  DB FAIL {asset_id[:14]} {size_name}: {e}")
                conn.rollback()
        if i % 50 == 0:
            el = time.time() - t0
            print(f"  {i}/{len(todo)} assets  made={made} skipped={skipped} "
                  f"failed={failed}  {el:.0f}s")

    print(f"\ndone: made={made} skipped={skipped} failed={failed} "
          f"in {time.time() - t0:.0f}s")
    print(f"renditions on disk: {len(list(OUT.rglob('*.webp'))) if OUT.exists() else 0}")
    return 0 if failed == 0 else 2


if __name__ == "__main__":
    sys.exit(main())
