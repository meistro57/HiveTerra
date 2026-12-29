#!/usr/bin/env python3
"""
Mission 017 — Reproducible, bounded NASA Blue Marble imagery importer.

Downloads ONLY when --remote is explicitly passed; defaults to offline mode
or --input <local-equirectangular-image> for deterministic offline testing.

Authoritative source:
  NASA EOSDIS GIBS (Global Imagery Browse Services)
  Layer: BlueMarble_ShadedRelief_Bathymetry (MODIS Blue Marble Next Generation,
         July 2004, Reto Stockli / NASA Earth Observatory)
  CRS:   EPSG:4326 (WGS84 equirectangular Plate Carree, -180..+180, -90..+90)
  TileMatrixSet: 500m
    - z=3: 10 x 5 grid of 512x512 tiles (exact 36 deg/tile, 5120x2560 global)
    - z=5: 40 x 20 grid of 512x512 tiles (exact 9 deg/tile, 20480x10240 global)
  License: NASA Public Domain (free to redistribute with attribution).
  No API key, no paid service, bounded explicit tile list.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image

GIBS_BASE = (
    "https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/"
    "BlueMarble_ShadedRelief_Bathymetry/default/500m"
)
ATTRIBUTION = (
    "NASA Earth Observatory / EOSDIS GIBS — Blue Marble Next Generation "
    "(Shaded Relief & Bathymetry, July 2004, Public Domain)"
)
SOURCE_URL = "https://earthdata.nasa.gov/eosdis/science-system-description/eosdis-components/gibs"
LICENSE_TEXT = "NASA Public Domain (open government earth observation imagery; attribution requested)"

# Bounded global z=3 tile matrix (10 cols x 5 rows = 50 tiles, exact 36 deg each)
Z3_COLS = 10
Z3_ROWS = 5
GIBS_TILE_PX = 512

# Output progressive tile grid (LOD 1: 8 cols x 4 rows = 32 tiles of 512x512 -> 4096x2048)
LOD1_COLS = 8
LOD1_ROWS = 4
LOD1_TILE_PX = 512

# Offline low-resolution fallback baseline (loads immediately, ~65 KB)
BASE_WIDTH = 1024
BASE_HEIGHT = 512

# Bounded LOD 2 high-detail regional focus over Great Lakes / Illinois Beach corridor
# NASA GIBS z=5 tiles: 40 cols x 20 rows (exact 9 deg/tile).
# cols 9..11 cover -99..-72 W; rows 4..5 cover 36..54 N (Lake Michigan is ~-88..-85 W, 41.6..46.1 N).
LOD2_Z = 5
LOD2_GLOBAL_COLS = 40
LOD2_GLOBAL_ROWS = 20
LOD2_COL_RANGE = (9, 11)  # inclusive -> 3 cols (-99..-72)
LOD2_ROW_RANGE = (4, 5)   # inclusive -> 2 rows (36..54 N)
LOD2_TILE_PX = 512

MAX_DOWNLOAD_BYTES = 16 * 1024 * 1024  # hard 16 MiB download ceiling


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def encode_jpeg(img: Image.Image, quality: int = 80) -> bytes:
    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True, progressive=False)
    return buf.getvalue()


def fetch_gibs_tile(z: int, row: int, col: int, timeout: int = 20) -> Tuple[int, int, int, bytes, str]:
    url = f"{GIBS_BASE}/{z}/{row}/{col}.jpeg"
    req = urllib.request.Request(url, headers={"User-Agent": "HiveTerra-ImageryImporter/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status} fetching {url}")
        data = resp.read(2 * 1024 * 1024)
    return z, row, col, data, url


def tile_bounds_deg(row: int, col: int, rows: int, cols: int) -> List[float]:
    """Return [west, south, east, north] in WGS84 degrees for top-left equirectangular grid."""
    lon_step = 360.0 / cols
    lat_step = 180.0 / rows
    west = -180.0 + col * lon_step
    east = west + lon_step
    north = 90.0 - row * lat_step
    south = north - lat_step
    return [round(west, 6), round(south, 6), round(east, 6), round(north, 6)]


def build_asset_pack(
    global_img: Image.Image,
    output_dir: Path,
    lod2_tiles_images: Optional[Dict[Tuple[int, int], Image.Image]] = None,
    access_date: str = "2026-12-29",
    source_mode: str = "offline-fixture",
    source_hashes: Optional[Dict[str, str]] = None,
    jpeg_quality: int = 80,
) -> dict:
    """
    Build the bounded progressive Earth imagery pack and manifest deterministically
    from a validated equirectangular RGB source image (plus optional LOD 2 high-res tiles).
    """
    if global_img.width < 256 or global_img.height < 128:
        raise ValueError(f"Source global image too small: {global_img.size}")
    if abs((global_img.width / global_img.height) - 2.0) > 0.02:
        raise ValueError(f"Source global image must be 2:1 equirectangular, got {global_img.size}")

    rgb = global_img.convert("RGB")
    output_dir.mkdir(parents=True, exist_ok=True)
    lod1_dir = output_dir / "lod1"
    lod1_dir.mkdir(parents=True, exist_ok=True)
    lod2_dir = output_dir / "lod2"
    lod2_dir.mkdir(parents=True, exist_ok=True)

    # 1. Offline low-resolution baseline (1024x512)
    base_img = rgb.resize((BASE_WIDTH, BASE_HEIGHT), Image.Resampling.LANCZOS)
    base_bytes = encode_jpeg(base_img, quality=jpeg_quality)
    base_rel = "base-1024x512.jpg"
    (output_dir / base_rel).write_bytes(base_bytes)

    # 2. LOD 1 global tiles (4 rows x 8 cols of 512x512 -> 4096x2048)
    lod1_canvas = rgb.resize((LOD1_COLS * LOD1_TILE_PX, LOD1_ROWS * LOD1_TILE_PX), Image.Resampling.LANCZOS)
    lod1_entries: List[dict] = []
    lod1_total_bytes = 0
    for row in range(LOD1_ROWS):
        for col in range(LOD1_COLS):
            box = (
                col * LOD1_TILE_PX,
                row * LOD1_TILE_PX,
                (col + 1) * LOD1_TILE_PX,
                (row + 1) * LOD1_TILE_PX,
            )
            crop = lod1_canvas.crop(box)
            tile_bytes = encode_jpeg(crop, quality=jpeg_quality)
            rel = f"lod1/r{row}_c{col}.jpg"
            (output_dir / rel).write_bytes(tile_bytes)
            lod1_total_bytes += len(tile_bytes)
            lod1_entries.append({
                "id": f"lod1_r{row}_c{col}",
                "lod": 1,
                "row": row,
                "col": col,
                "file": rel,
                "width": LOD1_TILE_PX,
                "height": LOD1_TILE_PX,
                "bounds": tile_bounds_deg(row, col, LOD1_ROWS, LOD1_COLS),
                "bytes": len(tile_bytes),
                "sha256": sha256_bytes(tile_bytes),
            })

    # 3. LOD 2 verified regional high-detail tiles (Great Lakes / Illinois Beach corridor)
    lod2_entries: List[dict] = []
    lod2_total_bytes = 0
    if lod2_tiles_images:
        for row in range(LOD2_ROW_RANGE[0], LOD2_ROW_RANGE[1] + 1):
            for col in range(LOD2_COL_RANGE[0], LOD2_COL_RANGE[1] + 1):
                if (row, col) not in lod2_tiles_images:
                    continue
                t_img = lod2_tiles_images[(row, col)].convert("RGB")
                if t_img.size != (LOD2_TILE_PX, LOD2_TILE_PX):
                    t_img = t_img.resize((LOD2_TILE_PX, LOD2_TILE_PX), Image.Resampling.LANCZOS)
                tile_bytes = encode_jpeg(t_img, quality=jpeg_quality)
                rel = f"lod2/z{LOD2_Z}_r{row}_c{col}.jpg"
                (output_dir / rel).write_bytes(tile_bytes)
                lod2_total_bytes += len(tile_bytes)
                lod2_entries.append({
                    "id": f"lod2_r{row}_c{col}",
                    "lod": 2,
                    "row": row,
                    "col": col,
                    "file": rel,
                    "width": LOD2_TILE_PX,
                    "height": LOD2_TILE_PX,
                    "bounds": tile_bounds_deg(row, col, LOD2_GLOBAL_ROWS, LOD2_GLOBAL_COLS),
                    "bytes": len(tile_bytes),
                    "sha256": sha256_bytes(tile_bytes),
                })

    lod2_bounds = None
    if lod2_entries:
        lod2_bounds = [
            min(t["bounds"][0] for t in lod2_entries),
            min(t["bounds"][1] for t in lod2_entries),
            max(t["bounds"][2] for t in lod2_entries),
            max(t["bounds"][3] for t in lod2_entries),
        ]

    manifest = {
        "format": "hiveterra-earth-imagery-v1",
        "name": "NASA Blue Marble Next Generation (Shaded Relief & Bathymetry, July 2004)",
        "layerId": "BlueMarble_ShadedRelief_Bathymetry",
        "datasetDate": "2004-07",
        "accessDate": access_date,
        "sourceMode": source_mode,
        "projection": "EPSG:4326",
        "horizontalCRS": "WGS84",
        "visualOnly": True,
        "disclaimer": (
            "Visual natural-color Earth imagery only; never replaces GEBCO 2025 scientific "
            "elevations or local NOAA/USACE IGLD85 measured grids, and never depicts observed "
            "current weather or flood events."
        ),
        "attribution": ATTRIBUTION,
        "license": LICENSE_TEXT,
        "sourceUrl": SOURCE_URL,
        "wmtsTemplate": f"{GIBS_BASE}/{{z}}/{{row}}/{{col}}.jpeg",
        "base": {
            "file": base_rel,
            "width": BASE_WIDTH,
            "height": BASE_HEIGHT,
            "bounds": [-180.0, -90.0, 180.0, 90.0],
            "bytes": len(base_bytes),
            "sha256": sha256_bytes(base_bytes),
        },
        "levels": [
            {
                "lod": 1,
                "label": "Global orbital (4096x2048)",
                "rows": LOD1_ROWS,
                "cols": LOD1_COLS,
                "tileWidth": LOD1_TILE_PX,
                "tileHeight": LOD1_TILE_PX,
                "minZoom": 1.0,
                "coverage": "global",
                "bounds": [-180.0, -90.0, 180.0, 90.0],
                "totalBytes": lod1_total_bytes,
                "tiles": lod1_entries,
            }
        ],
        "totalBytes": len(base_bytes) + lod1_total_bytes + lod2_total_bytes,
        "sourceTileCount": len(source_hashes or {}),
    }

    if lod2_entries and lod2_bounds:
        manifest["levels"].append({
            "lod": 2,
            "label": "Great Lakes regional corridor (NASA GIBS z=5, ~1.9 km/px)",
            "rows": LOD2_GLOBAL_ROWS,
            "cols": LOD2_GLOBAL_COLS,
            "tileWidth": LOD2_TILE_PX,
            "tileHeight": LOD2_TILE_PX,
            "minZoom": 2.2,
            "coverage": "regional",
            "regionNote": (
                "Verified high-resolution NASA Blue Marble z=5 tiles covering the Great Lakes "
                "and Illinois Beach corridor (-99 to -72 deg E, 36 to 54 deg N). Regions outside "
                "this corridor remain on LOD 1 global imagery."
            ),
            "bounds": lod2_bounds,
            "totalBytes": lod2_total_bytes,
            "tiles": lod2_entries,
        })

    if source_hashes:
        manifest["sourceDigestSha256"] = sha256_bytes(
            json.dumps(source_hashes, sort_keys=True).encode("utf-8")
        )

    manifest_path = output_dir / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest


def import_remote(output_dir: Path, access_date: str, jpeg_quality: int) -> dict:
    tasks: List[Tuple[int, int, int]] = []
    for r in range(Z3_ROWS):
        for c in range(Z3_COLS):
            tasks.append((3, r, c))
    for r in range(LOD2_ROW_RANGE[0], LOD2_ROW_RANGE[1] + 1):
        for c in range(LOD2_COL_RANGE[0], LOD2_COL_RANGE[1] + 1):
            tasks.append((LOD2_Z, r, c))

    downloaded_bytes = 0
    z3_images: Dict[Tuple[int, int], Image.Image] = {}
    z5_images: Dict[Tuple[int, int], Image.Image] = {}
    source_hashes: Dict[str, str] = {}

    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(fetch_gibs_tile, z, r, c) for (z, r, c) in tasks]
        for fut in as_completed(futs):
            z, r, c, data, url = fut.result()
            downloaded_bytes += len(data)
            if downloaded_bytes > MAX_DOWNLOAD_BYTES:
                raise RuntimeError(f"Download exceeded safety cap of {MAX_DOWNLOAD_BYTES} bytes")
            source_hashes[f"z{z}_r{r}_c{c}"] = sha256_bytes(data)
            img = Image.open(io.BytesIO(data)).convert("RGB")
            if img.size != (GIBS_TILE_PX, GIBS_TILE_PX):
                raise ValueError(f"Unexpected NASA GIBS tile dimensions {img.size} for {url}")
            if z == 3:
                z3_images[(r, c)] = img
            else:
                z5_images[(r, c)] = img

    # Stitch exact 5120x2560 global equirectangular master from NASA GIBS z=3 (10x5)
    global_img = Image.new("RGB", (Z3_COLS * GIBS_TILE_PX, Z3_ROWS * GIBS_TILE_PX))
    for r in range(Z3_ROWS):
        for c in range(Z3_COLS):
            global_img.paste(z3_images[(r, c)], (c * GIBS_TILE_PX, r * GIBS_TILE_PX))

    print(
        f"Fetched {len(tasks)} bounded NASA GIBS tiles ({downloaded_bytes / 1024:.1f} KiB raw); "
        f"building progressive pack in {output_dir}..."
    )
    return build_asset_pack(
        global_img=global_img,
        output_dir=output_dir,
        lod2_tiles_images=z5_images,
        access_date=access_date,
        source_mode="nasa-eosdis-gibs-wmts",
        source_hashes=source_hashes,
        jpeg_quality=jpeg_quality,
    )


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Import bounded NASA Blue Marble imagery tiles for HiveTerra.")
    parser.add_argument("--remote", action="store_true", help="Fetch bounded tiles from official NASA EOSDIS GIBS WMTS")
    parser.add_argument("--input", type=Path, help="Offline local 2:1 equirectangular image to tile instead of downloading")
    parser.add_argument("--output", type=Path, required=True, help="Output directory for manifest.json and JPEG tiles")
    parser.add_argument("--access-date", default="2026-12-29", help="Recorded access date (YYYY-MM-DD)")
    parser.add_argument("--quality", type=int, default=80, help="JPEG encoding quality (60..92)")
    args = parser.parse_args(argv)

    if args.quality < 60 or args.quality > 92:
        parser.error("--quality must be between 60 and 92")
    if args.remote and args.input:
        parser.error("Specify either --remote or --input, not both")
    if not args.remote and not args.input:
        parser.error("Offline by default: pass --input <local-image> or explicitly opt in with --remote")

    out_dir = args.output.resolve()
    if args.input:
        in_path = args.input.resolve()
        if not in_path.exists():
            parser.error(f"Input image does not exist: {in_path}")
        if out_dir == in_path.parent or out_dir == in_path:
            parser.error("Refusing to write into input directory")
        img = Image.open(in_path)
        manifest = build_asset_pack(
            global_img=img,
            output_dir=out_dir,
            access_date=args.access_date,
            source_mode="local-equirectangular-input",
            jpeg_quality=args.quality,
        )
    else:
        manifest = import_remote(out_dir, args.access_date, args.quality)

    print(
        f"Exported {manifest['format']}: base={manifest['base']['bytes']} B, "
        f"levels={len(manifest['levels'])}, total={manifest['totalBytes'] / 1024:.1f} KiB"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
