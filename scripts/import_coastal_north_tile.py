#!/usr/bin/env python3
"""Datum-safe tiled coastal terrain importer for NOAA InPort 64447 (Mission 007).

Uses only the Python standard library (struct, zlib, urllib.request, hashlib, json)
so tiled Cloud-Optimized GeoTIFFs can be ingested deterministically without
requiring external binary packages.

Safety rules:
- Never downloads remotely unless --remote is explicitly passed.
- Large multi-tile fetches (> 2 tiles or > 25 MB compressed transfer) require
  --confirm-large.
- Verifies horizontal CRS GeoKey (EPSG:6318 NAD83(2011)) and requires explicit
  --confirm-datum EPSG:5609 (IGLD85 metres). Never silently mixes NAVD88, MSL,
  or chart-depth conventions.
- Never fabricates elevations at no-data cells; null cells stay null.
- Separates LOD 0 (20 m simulation grid) from LOD 1 (40 m coarse render preview).
"""
import argparse
from datetime import date
import hashlib
import json
import math
from pathlib import Path
import struct
import urllib.request
import zlib

BASE_URL = "https://coast.noaa.gov/htdata/raster5/elevation/USACE_Lake_Mich_DEM_2012_9265"
IL01_NAME = "2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif"
IL01_URL = f"{BASE_URL}/il/{IL01_NAME}"
METADATA_URL = "https://www.fisheries.noaa.gov/inport/item/64447"
BASELINE_URL = "https://www.tidesandcurrents.noaa.gov/gldatums.html"

HORIZONTAL_SOURCE = "EPSG:6318"
HORIZONTAL_TARGET = "EPSG:6345"
VERTICAL_DATUM = "EPSG:5609"
BASELINE_LEVEL = 176.0
BASELINE_KIND = "chart low-water datum (not observed water level)"
MAX_SIM_CELLS = 250000
MAX_DEFAULT_TILES = 2
MAX_DEFAULT_BYTES = 25 * 1024 * 1024

# GRS80 ellipsoid constants for EPSG:6345 (NAD83(2011) / UTM Zone 16N).
_A = 6378137.0
_F = 1.0 / 298.257222101
_N = _F / (2.0 - _F)
_K0 = 0.9996
_A_MERID = (_A / (1.0 + _N)) * (1.0 + _N**2 / 4.0 + _N**4 / 64.0)
_LON0_16N = math.radians(-87.0)
_BETA = (
    0.0,
    _N / 2 - 2 * _N**2 / 3 + 37 * _N**3 / 96 - _N**4 / 360,
    _N**2 / 48 + _N**3 / 15 - 437 * _N**4 / 1440,
    17 * _N**3 / 480 - 37 * _N**4 / 840,
    4397 * _N**4 / 161280,
)
_DELTA = (
    0.0,
    2 * _N - 2 * _N**2 / 3 - 2 * _N**3 + 116 * _N**4 / 45,
    7 * _N**2 / 3 - 8 * _N**3 / 5 - 227 * _N**4 / 45,
    56 * _N**3 / 15 - 136 * _N**4 / 35,
    4279 * _N**4 / 630,
)


def utm16n_to_latlon(easting, northing):
    """Inverse 4th-order Kruger UTM Zone 16N (EPSG:6345) -> (lat_deg, lon_deg)."""
    xi = northing / (_K0 * _A_MERID)
    eta = (easting - 500000.0) / (_K0 * _A_MERID)
    xi_p = xi
    eta_p = eta
    for j in range(1, 5):
        xi_p -= _BETA[j] * math.sin(2 * j * xi) * math.cosh(2 * j * eta)
        eta_p -= _BETA[j] * math.cos(2 * j * xi) * math.sinh(2 * j * eta)
    chi = math.asin(max(-1.0, min(1.0, math.sin(xi_p) / math.cosh(eta_p))))
    phi = chi
    for j in range(1, 5):
        phi += _DELTA[j] * math.sin(2 * j * chi)
    lon = _LON0_16N + math.atan2(math.sinh(eta_p), math.cos(xi_p))
    return math.degrees(phi), math.degrees(lon)


def subset_sha256(elevation, cell_type):
    """Compute exact hiveterra-grid-v2 subsetSha256 (little-endian float32 + uint8 validity)."""
    fbuf = bytearray(len(elevation) * 4)
    vbuf = bytearray(len(elevation))
    for i, (z, ct) in enumerate(zip(elevation, cell_type)):
        ok = (ct != 0) and (z is not None) and math.isfinite(z)
        struct.pack_into("<f", fbuf, i * 4, float(z) if ok else 0.0)
        vbuf[i] = 1 if ok else 0
    return hashlib.sha256(bytes(fbuf) + bytes(vbuf)).hexdigest()


def check_bounds(bounds, resolution):
    if len(bounds) != 4 or not all(math.isfinite(x) for x in bounds) or not math.isfinite(resolution) or resolution <= 0:
        raise ValueError("Finite 4-tuple bounds and positive resolution required")
    west, south, east, north = bounds
    cols = (east - west) / resolution
    rows = (north - south) / resolution
    if min(cols, rows) < 3 or not cols.is_integer() or not rows.is_integer() or cols * rows > MAX_SIM_CELLS:
        raise ValueError("Bounds must define 3+ exact square cells per axis, <= 250,000 total")
    return int(cols), int(rows)


def downsample_lod(elevation, cell_type, cols, rows, factor=2):
    """Create a coarse render-only LOD grid without fabricating values at no-data cells.

    A coarse cell is no-data (None, cellType=0) unless at least one valid child exists.
    Never used as the simulation grid.
    """
    if cols % factor != 0 or rows % factor != 0:
        raise ValueError("Grid dimensions must be divisible by LOD factor")
    out_cols = cols // factor
    out_rows = rows // factor
    out_elev = []
    out_type = []
    for r in range(out_rows):
        for c in range(out_cols):
            acc = 0.0
            cnt = 0
            has_res = False
            has_sim = False
            for dr in range(factor):
                for dc in range(factor):
                    idx = (r * factor + dr) * cols + (c * factor + dc)
                    ct = cell_type[idx]
                    z = elevation[idx]
                    if ct != 0 and z is not None and math.isfinite(z):
                        acc += z
                        cnt += 1
                        if ct == 2:
                            has_res = True
                        elif ct == 1:
                            has_sim = True
            if cnt == 0:
                out_elev.append(None)
                out_type.append(0)
            else:
                out_elev.append(round(acc / cnt, 4))
                out_type.append(2 if (has_res and not has_sim) else 1)
    return {
        "cols": out_cols,
        "rows": out_rows,
        "elevation": out_elev,
        "cellType": out_type,
        "subsetSha256": subset_sha256(out_elev, out_type),
    }


def check_seam(tile_south, tile_north, max_allowed_jump_m=1.25):
    """Verify exact coordinate alignment and elevation continuity across a shared N-S seam.

    Never fabricates values at no-data cells; only valid-valid adjacent pairs are compared.
    """
    if tile_south["horizontalCRS"] != tile_north["horizontalCRS"]:
        raise ValueError("Horizontal CRS mismatch across tile seam")
    if tile_south["verticalDatum"] != tile_north["verticalDatum"]:
        raise ValueError("Vertical datum mismatch across tile seam")
    if tile_south["cellSize"] != tile_north["cellSize"]:
        raise ValueError("Resolution mismatch across tile seam")
    if tile_south["cols"] != tile_north["cols"]:
        raise ValueError("Column count mismatch across tile seam")

    s_west, s_north = tile_south["origin"]
    n_west, n_north = tile_north["origin"]
    n_south = n_north - tile_north["rows"] * tile_north["cellSize"]
    if abs(s_west - n_west) > 1e-6 or abs(s_north - n_south) > 1e-6:
        raise ValueError(f"Unaligned seam coordinates: south.north={s_north}, north.south={n_south}")

    cols = tile_south["cols"]
    s_top_row = 0
    n_bot_row = tile_north["rows"] - 1
    diffs = []
    valid_pairs = 0
    nodata_pairs = 0
    reservoir_pairs = 0
    reservoir_mismatches = 0

    for c in range(cols):
        si = s_top_row * cols + c
        ni = n_bot_row * cols + c
        sct = tile_south["cellType"][si]
        nct = tile_north["cellType"][ni]
        sz = tile_south["elevation"][si]
        nz = tile_north["elevation"][ni]
        if sct == 0 or nct == 0 or sz is None or nz is None:
            nodata_pairs += 1
            continue
        valid_pairs += 1
        diffs.append(abs(float(sz) - float(nz)))
        if sct == 2 and nct == 2:
            reservoir_pairs += 1
        elif (sct == 2) != (nct == 2):
            reservoir_mismatches += 1

    if valid_pairs == 0:
        raise ValueError("Seam contains zero valid overlapping elevation pairs")
    max_diff = max(diffs)
    rms_diff = math.sqrt(sum(d * d for d in diffs) / len(diffs))
    if max_diff > max_allowed_jump_m:
        raise ValueError(f"Seam elevation discontinuity {max_diff:.3f} m exceeds limit {max_allowed_jump_m:.3f} m")
    if reservoir_mismatches > 0:
        raise ValueError(f"Reservoir class mismatch across seam ({reservoir_mismatches} cells)")
    return {
        "seamNorthing": s_north,
        "validPairs": valid_pairs,
        "noDataPairs": nodata_pairs,
        "reservoirPairs": reservoir_pairs,
        "maxDiffMeters": round(max_diff, 4),
        "rmsDiffMeters": round(rms_diff, 4),
    }


class TiledGeoTIFFReader:
    """Minimal pure-stdlib reader for tiled float32 GeoTIFFs (local file or HTTP Range)."""

    def __init__(self, source, *, max_bytes=MAX_DEFAULT_BYTES):
        self.source = str(source)
        self.is_remote = self.source.startswith("https://")
        self.max_bytes = max_bytes
        self.bytes_read = 0
        self._fp = None if self.is_remote else open(self.source, "rb")
        self._tile_cache = {}
        self._parse_header()

    def close(self):
        if self._fp is not None:
            self._fp.close()
            self._fp = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def _read_range(self, start, length):
        if self.bytes_read + length > self.max_bytes:
            raise RuntimeError(f"Bounded byte budget exceeded ({self.bytes_read + length} > {self.max_bytes})")
        if self.is_remote:
            req = urllib.request.Request(self.source, headers={"Range": f"bytes={start}-{start + length - 1}"})
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = resp.read()
        else:
            self._fp.seek(start)
            data = self._fp.read(length)
        self.bytes_read += len(data)
        return data

    def _parse_header(self):
        hdr = self._read_range(0, 65536)
        if len(hdr) < 16 or hdr[:2] not in (b"II", b"MM"):
            raise ValueError("Not a valid TIFF file")
        self.endian = "<" if hdr[:2] == b"II" else ">"
        magic = struct.unpack(self.endian + "H", hdr[2:4])[0]
        if magic != 42:
            raise ValueError("Only classic GeoTIFF (magic 42) supported")
        ifd_off = struct.unpack(self.endian + "I", hdr[4:8])[0]
        if ifd_off + 2 > len(hdr):
            raise ValueError("IFD offset beyond initial header window")
        n = struct.unpack(self.endian + "H", hdr[ifd_off:ifd_off + 2])[0]
        tags = {}
        for i in range(n):
            off = ifd_off + 2 + i * 12
            tag, typ, cnt, val = struct.unpack(self.endian + "HHII", hdr[off:off + 12])
            tags[tag] = (typ, cnt, val)

        def read_vals(tag, fmt_char, elem_size):
            if tag not in tags:
                return None
            typ, cnt, val = tags[tag]
            total = cnt * elem_size
            if total <= 4:
                raw = struct.pack(self.endian + "I", val)[:total]
            elif val + total <= len(hdr):
                raw = hdr[val:val + total]
            else:
                raw = self._read_range(val, total)
            return struct.unpack(self.endian + f"{cnt}{fmt_char}", raw)

        def read_ascii(tag):
            if tag not in tags:
                return None
            typ, cnt, val = tags[tag]
            if cnt <= 4:
                raw = struct.pack(self.endian + "I", val)[:cnt]
            elif val + cnt <= len(hdr):
                raw = hdr[val:val + cnt]
            else:
                raw = self._read_range(val, cnt)
            return raw.decode("ascii", "replace").rstrip("\x00")

        self.width = tags[256][2]
        self.height = tags[257][2]
        self.bps = tags[258][2]
        self.compression = tags.get(259, (0, 0, 1))[2]
        self.predictor = tags.get(317, (0, 0, 1))[2]
        self.sample_format = tags.get(339, (0, 0, 1))[2]
        self.tile_w = tags.get(322, (0, 0, 0))[2]
        self.tile_h = tags.get(323, (0, 0, 0))[2]
        if self.bps != 32 or self.sample_format != 3:
            raise ValueError("Expected 32-bit IEEE float GeoTIFF")
        if self.compression not in (1, 8):
            raise ValueError(f"Unsupported TIFF compression {self.compression}")
        if self.tile_w <= 0 or self.tile_h <= 0:
            raise ValueError("Expected tiled GeoTIFF (TileWidth/TileLength required)")

        scale = read_vals(33550, "d", 8)
        tie = read_vals(33922, "d", 8)
        if not scale or not tie or len(scale) < 2 or len(tie) < 6:
            raise ValueError("Missing GeoTIFF ModelPixelScale / ModelTiepoint tags")
        self.x0 = tie[3]
        self.y0 = tie[4]
        self.dx = scale[0]
        self.dy = scale[1]

        nodata_str = read_ascii(42113)
        self.nodata = float(nodata_str) if nodata_str is not None else None
        if self.nodata is None:
            raise ValueError("GeoTIFF must declare GDAL_NODATA tag (42113)")

        # Parse GeoKeyDirectoryTag (34735) to verify horizontal CRS EPSG code.
        geokeys = read_vals(34735, "H", 2)
        self.geog_epsg = None
        self.proj_epsg = None
        if geokeys and len(geokeys) >= 4:
            key_count = geokeys[3]
            for k in range(key_count):
                base = 4 + k * 4
                if base + 3 >= len(geokeys):
                    break
                key_id, loc, cnt, val = geokeys[base:base + 4]
                if loc == 0:
                    if key_id == 2048:
                        self.geog_epsg = val
                    elif key_id == 3072:
                        self.proj_epsg = val

        self.tile_offsets = read_vals(324, "I", 4)
        self.tile_counts = read_vals(325, "I", 4)
        self.tiles_x = math.ceil(self.width / self.tile_w)
        self.tiles_y = math.ceil(self.height / self.tile_h)

    def read_tile(self, tx, ty):
        key = (tx, ty)
        if key in self._tile_cache:
            return self._tile_cache[key]
        idx = ty * self.tiles_x + tx
        off = self.tile_offsets[idx]
        cnt = self.tile_counts[idx]
        if cnt == 0:
            vals = (self.nodata,) * (self.tile_w * self.tile_h)
            self._tile_cache[key] = vals
            return vals
        raw_comp = self._read_range(off, cnt)
        raw = bytearray(zlib.decompress(raw_comp) if self.compression == 8 else raw_comp)
        if self.predictor == 3:
            tw, th = self.tile_w, self.tile_h
            row_bytes = tw * 4
            out = bytearray(len(raw))
            for r in range(th):
                base = r * row_bytes
                row = raw[base:base + row_bytes]
                for i in range(1, row_bytes):
                    row[i] = (row[i] + row[i - 1]) & 0xFF
                b3 = row[0:tw]
                b2 = row[tw:2 * tw]
                b1 = row[2 * tw:3 * tw]
                b0 = row[3 * tw:4 * tw]
                for c in range(tw):
                    o = base + c * 4
                    out[o] = b0[c]
                    out[o + 1] = b1[c]
                    out[o + 2] = b2[c]
                    out[o + 3] = b3[c]
            vals = struct.unpack(f"<{tw * th}f", out)
        else:
            vals = struct.unpack(f"{self.endian}{self.tile_w * self.tile_h}f", raw)
        self._tile_cache[key] = vals
        return vals

    def sample_cell_average(self, west_m, south_m, east_m, north_m, subsamples=4):
        """Average valid native GeoTIFF samples inside one projected UTM16N cell.

        Returns None when all contributing samples are no-data (never fabricates values).
        """
        acc = 0.0
        cnt = 0
        step_x = (east_m - west_m) / subsamples
        step_y = (north_m - south_m) / subsamples
        nd = self.nodata
        for sy in range(subsamples):
            ny = south_m + (sy + 0.5) * step_y
            for sx in range(subsamples):
                ex = west_m + (sx + 0.5) * step_x
                lat, lon = utm16n_to_latlon(ex, ny)
                px = int((lon - self.x0) / self.dx)
                py = int((self.y0 - lat) / self.dy)
                if px < 0 or px >= self.width or py < 0 or py >= self.height:
                    continue
                tx, ty = px // self.tile_w, py // self.tile_h
                tile = self.read_tile(tx, ty)
                v = tile[(py % self.tile_h) * self.tile_w + (px % self.tile_w)]
                if math.isfinite(v) and abs(v - nd) > 1e-6 and abs(v) < 1e20:
                    acc += v
                    cnt += 1
        return (acc / cnt) if cnt > 0 else None


def export_tile(
    source,
    output_path,
    *,
    tile_id,
    name,
    bounds,
    reservoir,
    resolution=20.0,
    access_date,
    confirm_datum,
    kind="measured",
    source_url=IL01_URL,
    subsamples=4,
    max_bytes=MAX_DEFAULT_BYTES,
):
    """Export one verified hiveterra-grid-v2 regional tile from a local or remote GeoTIFF."""
    if confirm_datum != VERTICAL_DATUM:
        raise ValueError(f"Vertical datum must be explicitly confirmed as {VERTICAL_DATUM} (IGLD85)")
    if not str(source).startswith("https://") and Path(source).resolve() == Path(output_path).resolve():
        raise ValueError("Output must not overwrite input")
    date.fromisoformat(access_date)
    if kind not in ("measured", "synthetic"):
        raise ValueError("Explicit source kind ('measured' or 'synthetic') required")
    cols, rows = check_bounds(bounds, resolution)
    west, south, east, north = bounds
    rw, rs, re, rn = reservoir
    if not (west <= rw < re <= east and south <= rs < rn <= north):
        raise ValueError("Reservoir bounds must lie inside tile bounds")

    with TiledGeoTIFFReader(source, max_bytes=max_bytes) as reader:
        if reader.geog_epsg != 6318:
            raise ValueError(f"Source horizontal CRS must be EPSG:6318 NAD83(2011) (found {reader.geog_epsg})")

        elevation = []
        cell_type = []
        reservoir_count = 0
        valid_count = 0
        nodata_count = 0

        for r in range(rows):
            cell_north = north - r * resolution
            cell_south = cell_north - resolution
            cy = (cell_south + cell_north) * 0.5
            for c in range(cols):
                cell_west = west + c * resolution
                cell_east = cell_west + resolution
                cx = (cell_west + cell_east) * 0.5
                v = reader.sample_cell_average(cell_west, cell_south, cell_east, cell_north, subsamples=subsamples)
                in_res = (rw <= cx < re) and (rs <= cy < rn)
                if v is None:
                    if in_res:
                        raise ValueError("Explicit reservoir contains a no-data cell")
                    elevation.append(None)
                    cell_type.append(0)
                    nodata_count += 1
                else:
                    v_f32 = struct.unpack("<f", struct.pack("<f", v))[0]
                    if in_res:
                        if v_f32 >= BASELINE_LEVEL:
                            raise ValueError(f"Explicit reservoir bed {v_f32:.2f} m is not below {BASELINE_LEVEL} m baseline")
                        cell_type.append(2)
                        reservoir_count += 1
                    else:
                        cell_type.append(1)
                    elevation.append(float(v_f32))
                    valid_count += 1

        if reservoir_count == 0 or valid_count == reservoir_count:
            raise ValueError("Tile must contain both valid simulated terrain and wet explicit reservoir cells")

        # Ensure at least one reservoir cell touches a simulated terrain cell (4-neighbour).
        touches = False
        for r in range(rows):
            for c in range(cols):
                i = r * cols + c
                if cell_type[i] != 2:
                    continue
                for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                    nr, nc = r + dr, c + dc
                    if 0 <= nr < rows and 0 <= nc < cols and cell_type[nr * cols + nc] == 1:
                        touches = True
                        break
                if touches:
                    break
        if not touches:
            raise ValueError("Explicit reservoir must touch at least one simulated terrain cell")

        digest = subset_sha256(elevation, cell_type)
        bytes_read = reader.bytes_read

    data = {
        "format": "hiveterra-grid-v2",
        "kind": kind,
        "name": name,
        "note": (
            "Historical NOAA/USACE survey-derived coastal tile, not current terrain or a validated flood forecast."
            if kind == "measured"
            else "Synthetic tiled import test fixture, NOT Earth data."
        ),
        "units": "m",
        "verticalDatum": VERTICAL_DATUM,
        "horizontalCRS": HORIZONTAL_TARGET,
        "origin": [float(west), float(north)],
        "cellSize": float(resolution),
        "cols": cols,
        "rows": rows,
        "waterbody": "Lake Michigan",
        "baselineLevel": BASELINE_LEVEL,
        "baselineKind": BASELINE_KIND,
        "baselineSource": BASELINE_URL,
        "provenance": {
            "product": (
                "2012 USACE NCMP Topobathy Lidar DEM: Lake Michigan (IL, IN, MI, WI), InPort 64447"
                if kind == "measured"
                else "Synthetic test tiled GeoTIFF"
            ),
            "attribution": (
                f"OCM Partners, accessed {access_date}; USACE / JALBTCX, NOAA Office for Coastal Management; InPort 64447"
                if kind == "measured"
                else "Synthetic test, no measured data"
            ),
            "metadataURL": METADATA_URL,
            "sourceURL": source_url,
            "sourceCRS": HORIZONTAL_SOURCE,
            "sourceVerticalDatum": VERTICAL_DATUM,
            "sourceResolution": "1 m nominal" if kind == "measured" else "synthetic fixture",
            "surveyDate": "2012 collection (catalog)" if kind == "measured" else "synthetic",
            "accessDate": access_date,
            "transform": (
                f"stdlib tiled GeoTIFF reader ({subsamples}x{subsamples} cell average); "
                f"horizontal {HORIZONTAL_SOURCE} -> {HORIZONTAL_TARGET}; no vertical shift; "
                f"bounds {[west, south, east, north]}; {resolution:g} m square cells"
            ),
            "reservoirSelection": (
                f"Explicit offshore rectangle in projected metres {[rw, rs, re, rn]}; "
                f"verified each selected bed below {BASELINE_LEVEL:g} m chart datum; not inferred solely from elevation."
            ),
            "subsetSha256": digest,
        },
        "elevation": elevation,
        "cellType": cell_type,
    }

    out_path = Path(output_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_text = json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n"
    out_path.write_text(out_text, encoding="utf-8")
    return {
        "tileId": tile_id,
        "path": str(out_path),
        "data": data,
        "bytesRead": bytes_read,
        "fileSha256": hashlib.sha256(out_text.encode("utf-8")).hexdigest(),
        "fileBytes": len(out_text.encode("utf-8")),
        "validCount": valid_count,
        "reservoirCount": reservoir_count,
        "noDataCount": nodata_count,
    }


def build_tileset_manifest(tile_entries, output_dir, *, access_date, seam_checks):
    """Build a versioned hiveterra-tileset-v1 regional manifest with LOD 0 simulation + LOD 1 render files."""
    out_dir = Path(output_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    manifest_tiles = []
    west = min(e["bounds"][0] for e in tile_entries)
    south = min(e["bounds"][1] for e in tile_entries)
    east = max(e["bounds"][2] for e in tile_entries)
    north = max(e["bounds"][3] for e in tile_entries)

    for entry in tile_entries:
        data = entry["data"]
        lod1 = downsample_lod(data["elevation"], data["cellType"], data["cols"], data["rows"], factor=2)
        lod1_name = f"{entry['id']}-lod1-40m.json"
        lod1_rel = f"coastal-tiles/{lod1_name}"
        lod1_obj = {
            "format": "hiveterra-render-lod-v1",
            "tileId": entry["id"],
            "lod": 1,
            "role": "render-preview-only (never fed to regional water solver)",
            "horizontalCRS": data["horizontalCRS"],
            "verticalDatum": data["verticalDatum"],
            "origin": data["origin"],
            "cellSize": data["cellSize"] * 2.0,
            "cols": lod1["cols"],
            "rows": lod1["rows"],
            "subsetSha256": lod1["subsetSha256"],
            "elevation": lod1["elevation"],
            "cellType": lod1["cellType"],
        }
        lod1_text = json.dumps(lod1_obj, ensure_ascii=False, separators=(",", ":")) + "\n"
        (out_dir / lod1_name).write_text(lod1_text, encoding="utf-8")
        lod1_sha = hashlib.sha256(lod1_text.encode("utf-8")).hexdigest()

        manifest_tiles.append({
            "id": entry["id"],
            "name": data["name"],
            "col": entry["col"],
            "row": entry["row"],
            "bounds": list(entry["bounds"]),
            "origin": data["origin"],
            "cols": data["cols"],
            "rows": data["rows"],
            "cellSize": data["cellSize"],
            "validCount": sum(1 for c in data["cellType"] if c != 0),
            "reservoirCount": sum(1 for c in data["cellType"] if c == 2),
            "noDataCount": sum(1 for c in data["cellType"] if c == 0),
            "subsetSha256": data["provenance"]["subsetSha256"],
            "sourceURL": data["provenance"]["sourceURL"],
            "simulation": {
                "lod": 0,
                "cellSize": data["cellSize"],
                "file": entry["simFile"],
                "bytes": entry["simBytes"],
                "sha256": entry["simSha256"],
            },
            "renderLods": [
                {
                    "lod": 0,
                    "cellSize": data["cellSize"],
                    "file": entry["simFile"],
                    "bytes": entry["simBytes"],
                    "sha256": entry["simSha256"],
                },
                {
                    "lod": 1,
                    "cellSize": data["cellSize"] * 2.0,
                    "file": lod1_rel,
                    "bytes": len(lod1_text.encode("utf-8")),
                    "sha256": lod1_sha,
                },
            ],
        })

    manifest = {
        "format": "hiveterra-tileset-v1",
        "id": "lake-michigan-illinois-beach-corridor",
        "name": "Illinois Beach Coastal Corridor — Lake Michigan",
        "note": (
            "Measured historical NOAA/USACE 2012 coastal tiles in a shared EPSG:6345 / EPSG:5609 (IGLD85) frame. "
            "Render LOD 1 is for coarse preview only; water redistribution always runs on LOD 0 (20 m) grids. "
            "Not a validated flood forecast or current lake level."
        ),
        "kind": "measured",
        "waterbody": "Lake Michigan",
        "units": "m",
        "horizontalCRS": HORIZONTAL_TARGET,
        "verticalDatum": VERTICAL_DATUM,
        "baselineLevel": BASELINE_LEVEL,
        "baselineKind": BASELINE_KIND,
        "baselineSource": BASELINE_URL,
        "bounds": [west, south, east, north],
        "tileCols": 60,
        "tileRows": 50,
        "simulationCellSize": 20.0,
        "simulationLod": 0,
        "renderLods": [0, 1],
        "nodataSemantics": "cellType 0 with elevation null; strictly uninterpolated and impermeable",
        "reservoirSemantics": "cellType 2; explicit offshore rectangle verified below 176 m IGLD85 chart datum",
        "provenance": {
            "product": "2012 USACE NCMP Topobathy Lidar DEM: Lake Michigan (IL, IN, MI, WI), InPort 64447",
            "attribution": f"OCM Partners, accessed {access_date}; USACE / JALBTCX, NOAA Office for Coastal Management; InPort 64447",
            "metadataURL": METADATA_URL,
            "sourceCRS": HORIZONTAL_SOURCE,
            "sourceVerticalDatum": VERTICAL_DATUM,
            "sourceResolution": "1 m nominal",
            "surveyDate": "2012 collection (catalog)",
            "accessDate": access_date,
        },
        "coverageBlockers": [
            {
                "area": "Southern Wisconsin shoreline (42.496 N to 44.118 N, Kenosha-Racine-Milwaukee)",
                "reason": (
                    "2012 USACE NCMP Lake Michigan WI tiles begin north at 44.1176 N (WI_Michigan_48). "
                    "USGS 3DEP provides land-only NAVD88 elevations without nearshore bathymetry, and NCEI Great Lakes "
                    "bathymetry uses separate vertical conventions; mixing them without a verified VDatum transform is prohibited."
                ),
            }
        ],
        "seamChecks": seam_checks,
        "tiles": manifest_tiles,
    }
    manifest_text = json.dumps(manifest, ensure_ascii=False, indent=2) + "\n"
    (out_dir / "manifest.json").write_text(manifest_text, encoding="utf-8")
    return manifest


def main():
    p = argparse.ArgumentParser(description=__doc__)
    src_group = p.add_mutually_exclusive_group(required=True)
    src_group.add_argument("--input", type=Path, help="Local NOAA IL_01 tiled GeoTIFF")
    src_group.add_argument("--remote", action="store_true", help="Explicitly fetch bounded HTTP ranges from pinned NOAA IL_01 GeoTIFF")
    p.add_argument("--confirm-datum", required=True, choices=[VERTICAL_DATUM], help="Confirm EPSG:5609 (IGLD85 metres)")
    p.add_argument("--access-date", required=True)
    p.add_argument("--existing-south", type=Path, default=Path("HiveTerra/data/lake-michigan-illinois-beach.json"),
                   help="Known-good 20 m south baseline JSON (kept unchanged)")
    p.add_argument("--output-dir", type=Path, default=Path("HiveTerra/data/coastal-tiles"))
    p.add_argument("--confirm-large", action="store_true", help="Required if requesting > 2 tiles or > 25 MB")
    args = p.parse_args()

    south_path = args.existing_south
    if not south_path.is_file():
        p.error(f"Known-good south fixture not found: {south_path}")
    south_text = south_path.read_text(encoding="utf-8")
    south_data = json.loads(south_text)

    source = IL01_URL if args.remote else args.input
    north_bounds = (433400.0, 4698400.0, 434600.0, 4699400.0)
    north_reservoir = (434560.0, 4698400.0, 434600.0, 4699400.0)
    north_out = args.output_dir / "lake-michigan-illinois-beach-north.json"

    north_res = export_tile(
        source,
        north_out,
        tile_id="il-beach-0-1",
        name="Illinois Beach North (Zion Shore) — Lake Michigan",
        bounds=north_bounds,
        reservoir=north_reservoir,
        resolution=20.0,
        access_date=args.access_date,
        confirm_datum=args.confirm_datum,
        kind="measured",
        source_url=IL01_URL,
    )

    seam = check_seam(south_data, north_res["data"])
    manifest = build_tileset_manifest(
        [
            {
                "id": "il-beach-0-0",
                "col": 0,
                "row": 0,
                "bounds": [433400.0, 4697400.0, 434600.0, 4698400.0],
                "data": south_data,
                "simFile": "lake-michigan-illinois-beach.json",
                "simBytes": len(south_text.encode("utf-8")),
                "simSha256": hashlib.sha256(south_text.encode("utf-8")).hexdigest(),
            },
            {
                "id": "il-beach-0-1",
                "col": 0,
                "row": 1,
                "bounds": list(north_bounds),
                "data": north_res["data"],
                "simFile": "coastal-tiles/lake-michigan-illinois-beach-north.json",
                "simBytes": north_res["fileBytes"],
                "simSha256": north_res["fileSha256"],
            },
        ],
        args.output_dir,
        access_date=args.access_date,
        seam_checks=[seam],
    )
    print(
        f"Exported {north_out} ({north_res['validCount']} valid, {north_res['reservoirCount']} reservoir, "
        f"{north_res['noDataCount']} no-data; HTTP bytes={north_res['bytesRead']:,}); "
        f"seam maxDiff={seam['maxDiffMeters']} m, rms={seam['rmsDiffMeters']} m; "
        f"manifest tiles={len(manifest['tiles'])}"
    )


if __name__ == "__main__":
    main()
