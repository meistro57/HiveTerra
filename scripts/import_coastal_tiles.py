#!/usr/bin/env python3
"""Reproducible stdlib-only NOAA 2012 NCMP tiled regional importer.

Reads only the required 512x512 Deflate/predictor-3 blocks from pinned
NAD83(2011)/IGLD85 GeoTIFFs by explicit HTTP Range requests (or local originals),
averages valid 1 m source pixel centres into the documented 20 m EPSG:6345 grid,
and writes deterministic tile JSON plus a regional manifest. No GDAL, NumPy,
vertical datum shift, interpolation or gap filling is used.
"""
import argparse
import array
from datetime import date
import hashlib
import json
import math
import struct
from pathlib import Path
import urllib.request
import zlib

PRODUCT = "2012 USACE NCMP Topobathy Lidar DEM: Lake Michigan (IL, IN, MI, WI), InPort 64447"
ATTRIBUTION = "OCM Partners; USACE / JALBTCX, NOAA Office for Coastal Management; InPort 64447"
METADATA_URL = "https://www.fisheries.noaa.gov/inport/item/64447"
INDEX_URL = "https://coast.noaa.gov/htdata/raster5/elevation/USACE_Lake_Mich_DEM_2012_9265/"
BASELINE_SOURCE = "https://www.tidesandcurrents.noaa.gov/gldatums.html"
SOURCE_BASE = INDEX_URL
SOURCE_HORIZONTAL = "EPSG:6318"
SOURCE_VERTICAL = "EPSG:5609"
TARGET = "EPSG:6345"
WATERBODY = "Lake Michigan"
BASELINE = 176.0
RESOLUTION = 20.0
TILE_COLS = 60
TILE_ROWS = 50
BOUNDS = (433400.0, 4694400.0, 434600.0, 4698400.0)
RESERVOIR_X = (434560.0, 434600.0)
SUPPORTED_BOUNDS = (431000.0, 4690000.0, 436000.0, 4704000.0)
MAX_REGION_CELLS = 250000
MAX_BLOCKS = 128
MAX_FETCH_BYTES = 64 * 1024 * 1024
NODATA = -3.4028234663852886e38
SOURCE_TILES = (
    {
        "id": "il-01",
        "name": "il/2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif",
        "url": SOURCE_BASE + "il/2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif",
        "surveyDate": "2012 collection (catalog)",
    },
    {
        "id": "il-02",
        "name": "il/2012_NCMP_IL_Michigan_02_BareEarth_1mGrid.tif",
        "url": SOURCE_BASE + "il/2012_NCMP_IL_Michigan_02_BareEarth_1mGrid.tif",
        "surveyDate": "2012 collection (catalog)",
    },
)
SOURCE_BY_ID = {item["id"]: item for item in SOURCE_TILES}


class SourceError(ValueError):
    pass


class RangeReader:
    def __init__(self, label):
        self.label = label
        self.bytes_read = 0
        self.requests = 0

    def read(self, offset, size):
        if offset < 0 or size < 0:
            raise SourceError("Negative range request")
        if size > MAX_FETCH_BYTES:
            raise SourceError("Range request exceeds fetch cap")
        data = self._read(offset, size)
        if len(data) != size:
            raise SourceError(f"Short read from {self.label}: {len(data)} != {size}")
        self.bytes_read += size
        self.requests += 1
        return data


class UrlRangeReader(RangeReader):
    def __init__(self, url):
        super().__init__(url)
        self.url = url

    def _read(self, offset, size):
        if size == 0:
            return b""
        req = urllib.request.Request(
            self.url,
            headers={"Range": f"bytes={offset}-{offset + size - 1}", "User-Agent": "HiveTerra/1.0"},
        )
        with urllib.request.urlopen(req, timeout=45) as response:
            return response.read(size)


class FileRangeReader(RangeReader):
    def __init__(self, path):
        super().__init__(str(path))
        self._file = open(path, "rb")

    def _read(self, offset, size):
        if size == 0:
            return b""
        self._file.seek(offset)
        return self._file.read(size)

    def close(self):
        self._file.close()


def _tag_type_size(typ):
    sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8}
    if typ not in sizes:
        raise SourceError(f"Unsupported TIFF tag type {typ}")
    return sizes[typ]


def _parse_ifd(reader):
    head = reader.read(0, 8)
    if head[:2] != b"II" or struct.unpack("<H", head[2:4])[0] != 42:
        raise SourceError("Only classic little-endian TIFF is supported")
    ifd = struct.unpack("<I", head[4:8])[0]
    count = struct.unpack("<H", reader.read(ifd, 2))[0]
    raw = reader.read(ifd + 2, count * 12 + 4)
    entries = {}
    for i in range(count):
        block = raw[i * 12:(i + 1) * 12]
        tag, typ, n = struct.unpack("<HHI", block[:8])
        value_field = block[8:12]
        size = _tag_type_size(typ)
        total = size * n
        if total <= 4:
            offset = ifd + 2 + i * 12 + 8
        else:
            offset = struct.unpack("<I", value_field)[0]
        entries[tag] = (typ, n, offset, value_field)

    def values(tag):
        if tag not in entries:
            return None
        typ, n, offset, field = entries[tag]
        size = _tag_type_size(typ)
        data = field[:size * n] if size * n <= 4 else reader.read(offset, size * n)
        if typ == 1:
            return list(data)
        if typ == 2:
            return data.split(b"\0", 1)[0].decode("latin1")
        if typ == 3:
            return list(struct.unpack("<" + "H" * n, data))
        if typ == 4:
            return list(struct.unpack("<" + "I" * n, data))
        if typ == 12:
            return list(struct.unpack("<" + "d" * n, data))
        raise SourceError(f"Unsupported TIFF tag type {typ}")

    return values


class TiffSource:
    def __init__(self, reader, label):
        self.reader = reader
        self.label = label
        values = _parse_ifd(reader)
        self.width = values(256)[0]
        self.height = values(257)[0]
        if values(258)[0] != 32 or values(259)[0] != 8 or values(277)[0] != 1:
            raise SourceError("Expected single-band 32-bit Deflate float TIFF")
        if values(284)[0] != 1 or values(339)[0] != 3 or values(317)[0] != 3:
            raise SourceError("Expected contiguous IEEE float with Predictor=3")
        self.tile_w = values(322)[0]
        self.tile_h = values(323)[0]
        self.tile_offsets = values(324)
        self.tile_counts = values(325)
        if not self.tile_w or not self.tile_h or self.tile_w * self.tile_h * 4 > 4 * 1024 * 1024:
            raise SourceError("Invalid TIFF tile dimensions")
        self.tiles_across = (self.width + self.tile_w - 1) // self.tile_w
        self.tiles_down = (self.height + self.tile_h - 1) // self.tile_h
        if len(self.tile_offsets) != self.tiles_across * self.tiles_down or len(self.tile_counts) != len(self.tile_offsets):
            raise SourceError("Invalid TIFF tile offset/count arrays")
        scale = values(33550)
        tie = values(33922)
        if not scale or not tie or len(scale) != 3 or len(tie) != 6:
            raise SourceError("Missing GeoTIFF pixel scale/tiepoint")
        self.scale_x, self.scale_y = scale[0], scale[1]
        self.lon0, self.lat0 = tie[3], tie[4]
        if not (math.isfinite(self.scale_x) and math.isfinite(self.scale_y) and self.scale_x > 0 and self.scale_y > 0):
            raise SourceError("Invalid GeoTIFF pixel scale")
        self.nodata = float(values(42113))
        if self.nodata > -1e38:
            raise SourceError("Unexpected source no-data sentinel")
        keys = values(34735)
        if not keys or len(keys) < 8:
            raise SourceError("Missing GeoTIFF key directory")
        geo_keys = {}
        key_count = keys[3]
        for i in range(key_count):
            base = 4 + i * 4
            key_id, location, key_n, value = keys[base:base + 4]
            if location == 0 and key_n == 1:
                geo_keys[key_id] = value
        if geo_keys.get(2048) != 6318:
            raise SourceError("Source horizontal CRS must be EPSG:6318; no implicit datum conversion")
        self.geo_keys = geo_keys

    def tile_bounds(self):
        west = self.lon0
        east = self.lon0 + self.width * self.scale_x
        north = self.lat0
        south = self.lat0 - self.height * self.scale_y
        return [west, south, east, north]

    def _decode_row(self, data, row_index):
        row_len = self.tile_w * 4
        row = bytearray(data[row_index * row_len:(row_index + 1) * row_len])
        if len(row) != row_len:
            raise SourceError("Short TIFF tile row")
        acc = 0
        for i in range(row_len):
            acc = (acc + row[i]) & 255
            row[i] = acc
        wc = self.tile_w
        out = bytearray(row_len)
        out[0::4] = row[3 * wc:4 * wc]
        out[1::4] = row[2 * wc:3 * wc]
        out[2::4] = row[1 * wc:2 * wc]
        out[3::4] = row[0:wc]
        return struct.unpack("<" + "f" * wc, out)

    def decode_block(self, bx, by):
        idx = by * self.tiles_across + bx
        offset, count = self.tile_offsets[idx], self.tile_counts[idx]
        if count <= 0 or count > 4 * 1024 * 1024:
            raise SourceError("Invalid TIFF block byte count")
        raw = self.reader.read(offset, count)
        if self.reader.bytes_read > MAX_FETCH_BYTES:
            raise SourceError("Fetch cap exceeded")
        data = zlib.decompress(raw)
        if len(data) != self.tile_w * self.tile_h * 4:
            raise SourceError("Unexpected decompressed tile length")
        rows = []
        for local_row in range(self.tile_h):
            rows.append(self._decode_row(data, local_row))
        return rows

    def blocks_for_pixel_rect(self, col0, row0, col1, row1):
        bx0 = max(0, col0 // self.tile_w)
        bx1 = min(self.tiles_across - 1, col1 // self.tile_w)
        by0 = max(0, row0 // self.tile_h)
        by1 = min(self.tiles_down - 1, row1 // self.tile_h)
        for by in range(by0, by1 + 1):
            for bx in range(bx0, bx1 + 1):
                yield bx, by


def latlon_to_utm(lat, lon, zone=16):
    a = 6378137.0
    f = 1 / 298.257222101
    e2 = 2 * f - f * f
    ep2 = e2 / (1 - e2)
    k0 = 0.9996
    latr = math.radians(lat)
    lonr = math.radians(lon)
    lon0 = math.radians(zone * 6 - 183)
    sinlat = math.sin(latr)
    coslat = math.cos(latr)
    n = a / math.sqrt(1 - e2 * sinlat * sinlat)
    t = math.tan(latr) ** 2
    c = ep2 * coslat * coslat
    aa = coslat * (lonr - lon0)
    m = a * (
        (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * latr
        - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * latr)
        + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * latr)
        - (35 * e2 ** 3 / 3072) * math.sin(6 * latr)
    )
    x = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t ** 2 + 72 * c - 58 * ep2) * aa ** 5 / 120) + 500000.0
    y = k0 * (
        m + n * math.tan(latr) * (
            aa ** 2 / 2
            + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24
            + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * aa ** 6 / 720
        )
    )
    return x, y


def utm_to_latlon(easting, northing, zone=16):
    a = 6378137.0
    f = 1 / 298.257222101
    e2 = 2 * f - f * f
    ep2 = e2 / (1 - e2)
    k0 = 0.9996
    x = easting - 500000.0
    m = northing / k0
    mu = m / (a * (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256))
    e1 = (1 - math.sqrt(1 - e2)) / (1 + math.sqrt(1 - e2))
    phi1 = (
        mu
        + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * math.sin(2 * mu)
        + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * math.sin(4 * mu)
        + (151 * e1 ** 3 / 96) * math.sin(6 * mu)
        + (1097 * e1 ** 4 / 512) * math.sin(8 * mu)
    )
    c1 = ep2 * math.cos(phi1) ** 2
    t1 = math.tan(phi1) ** 2
    n1 = a / math.sqrt(1 - e2 * math.sin(phi1) ** 2)
    r1 = a * (1 - e2) / (1 - e2 * math.sin(phi1) ** 2) ** 1.5
    d = x / (n1 * k0)
    lat = phi1 - (n1 * math.tan(phi1) / r1) * (
        d ** 2 / 2
        - (5 + 3 * t1 + 10 * c1 - 4 * c1 ** 2 - 9 * ep2) * d ** 4 / 24
        + (61 + 90 * t1 + 298 * c1 + 45 * t1 ** 2 - 252 * ep2 - 3 * c1 ** 2) * d ** 6 / 720
    )
    lon = (
        d
        - (1 + 2 * t1 + c1) * d ** 3 / 6
        + (5 - 2 * c1 + 28 * t1 - 3 * c1 ** 2 + 8 * ep2 + 24 * t1 ** 2) * d ** 5 / 120
    ) / math.cos(phi1)
    return math.degrees(lat), math.degrees(lon) + (zone * 6 - 183)


def _grid_projection(lat, lon_origin, zone=16):
    a = 6378137.0
    f = 1 / 298.257222101
    e2 = 2 * f - f * f
    ep2 = e2 / (1 - e2)
    k0 = 0.9996
    latr = math.radians(lat)
    sinlat = math.sin(latr)
    coslat = math.cos(latr)
    tanlat = math.tan(latr)
    n = a / math.sqrt(1 - e2 * sinlat * sinlat)
    t = tanlat * tanlat
    c = ep2 * coslat * coslat
    m = a * (
        (1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * latr
        - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * latr)
        + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * latr)
        - (35 * e2 ** 3 / 3072) * math.sin(6 * latr)
    )
    return (k0, n, t, c, ep2, m, coslat, tanlat, math.radians(zone * 6 - 183))


def _row_xy(proj, lon):
    k0, n, t, c, ep2, m, coslat, tanlat, lon0 = proj
    aa = coslat * (math.radians(lon) - lon0)
    x = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t ** 2 + 72 * c - 58 * ep2) * aa ** 5 / 120) + 500000.0
    y = k0 * (
        m + n * tanlat * (
            aa ** 2 / 2
            + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24
            + (61 - 58 * t + t * t + 600 * c - 330 * ep2) * aa ** 6 / 720
        )
    )
    return x, y


def _validate_bounds(bounds, resolution, tile_cols, tile_rows):
    if len(bounds) != 4 or not all(math.isfinite(x) for x in bounds):
        raise SourceError("Finite bounds required")
    if not math.isfinite(resolution) or resolution <= 0:
        raise SourceError("Positive resolution required")
    west, south, east, north = bounds
    sw, ss, se, sn = SUPPORTED_BOUNDS
    if west < sw or east > se or south < ss or north > sn:
        raise SourceError("Region outside supported Illinois Beach 2012 NCMP area")
    cols_f = (east - west) / resolution
    rows_f = (north - south) / resolution
    if not cols_f.is_integer() or not rows_f.is_integer() or min(cols_f, rows_f) < 3 or cols_f * rows_f > MAX_REGION_CELLS:
        raise SourceError("Bounds must define 3+ exact square cells within region cap")
    cols, rows = int(cols_f), int(rows_f)
    if tile_cols <= 0 or tile_rows <= 0 or cols % tile_cols != 0 or rows % tile_rows != 0:
        raise SourceError("Region dimensions must be exact multiples of tile size")
    return cols, rows, cols // tile_cols, rows // tile_rows


def _pixel_rect(source, bounds, resolution):
    west, south, east, north = bounds
    lons, lats = [], []
    for x, y in (
        (west, south), (west, north), (east, south), (east, north),
        ((west + east) / 2, south), ((west + east) / 2, north),
        (west, (south + north) / 2), (east, (south + north) / 2),
    ):
        lat, lon = utm_to_latlon(x, y)
        lons.append(lon)
        lats.append(lat)
    margin = 8
    col0 = max(0, int(math.floor((min(lons) - source.lon0) / source.scale_x)) - margin)
    col1 = min(source.width - 1, int(math.ceil((max(lons) - source.lon0) / source.scale_x)) + margin)
    row0 = max(0, int(math.floor((source.lat0 - max(lats)) / source.scale_y)) - margin)
    row1 = min(source.height - 1, int(math.ceil((source.lat0 - min(lats)) / source.scale_y)) + margin)
    if col0 > col1 or row0 > row1:
        return None
    return col0, row0, col1, row1


def _subset_digest(elevation, cell_type):
    raw = bytearray()
    valid = bytearray()
    for value, kind in zip(elevation, cell_type):
        raw.extend(struct.pack("<f", 0.0 if value is None else float(value)))
        valid.append(1 if kind != 0 else 0)
    return hashlib.sha256(bytes(raw) + bytes(valid)).hexdigest()


def _manifest_tile_entry(tile_id, row, col, bounds, tile_cols, tile_rows, cell_size, file_rel, file_bytes, subset_sha, source_ids):
    return {
        "id": tile_id,
        "row": row,
        "col": col,
        "bounds": [float(x) for x in bounds],
        "cols": tile_cols,
        "rows": tile_rows,
        "cellSize": cell_size,
        "file": file_rel,
        "bytes": len(file_bytes),
        "sha256": hashlib.sha256(file_bytes).hexdigest(),
        "subsetSha256": subset_sha,
        "sourceTiles": sorted(source_ids, key=lambda item: item),
    }


def export_region(sources, output_dir, manifest_path, *, existing_tile=None, bounds=BOUNDS, resolution=RESOLUTION,
                  tile_cols=TILE_COLS, tile_rows=TILE_ROWS, access_date, kind="measured"):
    if kind not in ("measured", "synthetic"):
        raise SourceError("Explicit source kind required")
    date.fromisoformat(access_date)
    cols, rows, grid_cols, grid_rows = _validate_bounds(bounds, resolution, tile_cols, tile_rows)
    west, south, east, north = bounds
    if not sources:
        raise SourceError("At least one source tile is required")
    labeled = []
    for label, reader in sources:
        if label not in SOURCE_BY_ID:
            raise SourceError(f"Unknown pinned source id {label}")
        source = TiffSource(reader, label)
        labeled.append((label, source))
    ref = labeled[0][1]
    source_rects = {}
    for label, source in labeled:
        rect = _pixel_rect(source, bounds, resolution)
        if rect is None:
            raise SourceError("Source tile does not intersect region")
        source_rects[label] = rect
    origins = {}
    for label, source in labeled:
        col_off = int(round((source.lon0 - ref.lon0) / ref.scale_x))
        row_off = int(round((ref.lat0 - source.lat0) / ref.scale_y))
        origins[label] = (col_off, row_off)
    global_cols = []
    global_rows = []
    for label, source in labeled:
        rect = source_rects[label]
        col_off, row_off = origins[label]
        global_cols.extend([col_off + rect[0], col_off + rect[2]])
        global_rows.extend([row_off + rect[1], row_off + rect[3]])
    gcol_min, gcol_max = min(global_cols), max(global_cols)
    grow_min, grow_max = min(global_rows), max(global_rows)
    gw = gcol_max - gcol_min + 1
    gh = grow_max - grow_min + 1
    seen = bytearray(gw * gh)
    seen_val = array.array("f", [0.0]) * (gw * gh)
    sums = [0.0] * (cols * rows)
    counts = [0] * (cols * rows)
    tile_sources = [set() for _ in range(grid_cols * grid_rows)]
    overlap_count = 0
    overlap_sum = 0.0
    overlap_max = 0.0
    for label, source in labeled:
        col0, row0, col1, row1 = source_rects[label]
        col_off, row_off = origins[label]
        for bx, by in source.blocks_for_pixel_rect(col0, row0, col1, row1):
            block = source.decode_block(bx, by)
            for local_row in range(source.tile_h):
                grow = by * source.tile_h + local_row
                if grow < row0 or grow > row1 or grow >= source.height:
                    continue
                lat = source.lat0 - (grow + 0.5) * source.scale_y
                proj = _grid_projection(lat, source.lon0)
                vals = block[local_row]
                for local_col in range(source.tile_w):
                    gcol = bx * source.tile_w + local_col
                    if gcol < col0 or gcol > col1 or gcol >= source.width:
                        continue
                    value = vals[local_col]
                    if not math.isfinite(value) or value == source.nodata:
                        continue
                    lon = source.lon0 + (gcol + 0.5) * source.scale_x
                    x, y = _row_xy(proj, lon)
                    cell_col = int(math.floor((x - west) / resolution))
                    cell_row = int(math.floor((north - y) / resolution))
                    if cell_col < 0 or cell_col >= cols or cell_row < 0 or cell_row >= rows:
                        continue
                    idx = (cell_row * cols) + cell_col
                    gidx = (row_off + grow - grow_min) * gw + (gcol + col_off - gcol_min)
                    if seen[gidx]:
                        delta = abs(value - seen_val[gidx])
                        overlap_count += 1
                        overlap_sum += delta
                        if delta > overlap_max:
                            overlap_max = delta
                        continue
                    seen[gidx] = 1
                    seen_val[gidx] = value
                    sums[idx] += value
                    counts[idx] += 1
                    tile_index = (cell_row // tile_rows) * grid_cols + (cell_col // tile_cols)
                    tile_sources[tile_index].add(label)
    if overlap_count and overlap_max > 1.0:
        raise SourceError(f"Source tile overlap differs by {overlap_max:g} m (> 1.0 m tolerance)")

    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = Path(manifest_path)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    base_dir = manifest_path.parent
    tile_entries = []
    existing_path = Path(existing_tile) if existing_tile else None
    if existing_path and existing_path.resolve() == manifest_path.resolve():
        raise SourceError("Manifest must not overwrite existing fixture")
    for tile_row in range(grid_rows):
        for tile_col in range(grid_cols):
            tile_index = tile_row * grid_cols + tile_col
            tile_id = f"r{tile_row}c{tile_col}"
            tile_west = west + tile_col * tile_cols * resolution
            tile_north = north - tile_row * tile_rows * resolution
            tile_south = tile_north - tile_rows * resolution
            tile_east = tile_west + tile_cols * resolution
            tile_bounds = (tile_west, tile_south, tile_east, tile_north)
            if existing_path and tile_row == 0 and tile_col == 0:
                raw = existing_path.read_bytes()
                existing = json.loads(raw.decode("utf-8"))
                if (existing.get("cols"), existing.get("rows")) != (tile_cols, tile_rows):
                    raise SourceError("Existing fixture dimensions do not match tile size")
                if existing.get("origin") != [tile_west, tile_north] or existing.get("cellSize") != resolution:
                    raise SourceError("Existing fixture origin/cell size does not match manifest grid")
                try:
                    rel = str(existing_path.resolve().relative_to(base_dir.resolve())).replace("\\", "/")
                except ValueError as exc:
                    raise SourceError("Existing fixture must be inside manifest base directory") from exc
                digest = _subset_digest(existing["elevation"], existing["cellType"])
                if digest != existing["provenance"]["subsetSha256"]:
                    raise SourceError("Existing fixture subset digest mismatch")
                tile_entries.append(_manifest_tile_entry(tile_id, tile_row, tile_col, tile_bounds, tile_cols, tile_rows, resolution,
                                                         rel, raw, digest, {"il-01"}))
                continue
            elevations = []
            cell_types = []
            for local_r in range(tile_rows):
                for local_c in range(tile_cols):
                    r = tile_row * tile_rows + local_r
                    c = tile_col * tile_cols + local_c
                    idx = r * cols + c
                    count = counts[idx]
                    if count == 0:
                        elevations.append(None)
                        cell_types.append(0)
                        continue
                    value = round(sums[idx] / count, 4)
                    center_x = west + (c + 0.5) * resolution
                    if RESERVOIR_X[0] <= center_x < RESERVOIR_X[1] and value >= BASELINE:
                        raise SourceError("Explicit reservoir cell bed is not below baseline")
                    if RESERVOIR_X[0] <= center_x < RESERVOIR_X[1]:
                        cell_types.append(2)
                    else:
                        cell_types.append(1)
                    elevations.append(value)
            if 2 not in cell_types or 1 not in cell_types:
                raise SourceError("Each new tile requires simulated terrain touching the explicit reservoir")
            sources_used = tile_sources[tile_index] or {"il-01"}
            source_names = sorted(SOURCE_BY_ID[item]["name"] for item in sources_used)
            provenance = {
                "product": PRODUCT,
                "attribution": f"OCM Partners, accessed {access_date}; USACE / JALBTCX, NOAA Office for Coastal Management; InPort 64447",
                "metadataURL": METADATA_URL,
                "sourceURL": INDEX_URL,
                "sourceCRS": SOURCE_HORIZONTAL,
                "sourceVerticalDatum": SOURCE_VERTICAL,
                "sourceResolution": "1 m nominal",
                "surveyDate": "2012 collection (catalog)",
                "accessDate": access_date,
                "transform": f"scripts/import_coastal_tiles.py; horizontal EPSG:6318 -> EPSG:6345; average of valid 1 m source pixel centres inside {resolution:g} m square cells; no vertical shift; priority {', '.join(item[0] for item in labeled)}; bounds {list(bounds)}",
                "reservoirSelection": f"Explicit offshore strip in projected metres x [{RESERVOIR_X[0]}, {RESERVOIR_X[1]}) over region rows; verified each selected bed below 176 m chart datum; no-data cells are not fabricated.",
                "sourceTiles": source_names,
                "subsetSha256": _subset_digest(elevations, cell_types),
            }
            tile = {
                "format": "hiveterra-grid-v2",
                "kind": kind,
                "name": f"Lake Michigan - Illinois Beach regional tile {tile_id}",
                "note": "Historical NOAA/USACE survey-derived raster tile, not current terrain or a validated flood forecast.",
                "units": "m",
                "verticalDatum": SOURCE_VERTICAL,
                "horizontalCRS": TARGET,
                "origin": [tile_west, tile_north],
                "cellSize": resolution,
                "cols": tile_cols,
                "rows": tile_rows,
                "waterbody": WATERBODY,
                "baselineLevel": BASELINE,
                "baselineKind": "chart low-water datum (not observed water level)",
                "baselineSource": BASELINE_SOURCE,
                "provenance": provenance,
                "elevation": elevations,
                "cellType": cell_types,
            }
            tile_path = output_dir / f"{tile_id}.json"
            raw = (json.dumps(tile, ensure_ascii=True, separators=(",", ":")) + "\n").encode("utf-8")
            tile_path.write_bytes(raw)
            try:
                rel = str(tile_path.resolve().relative_to(base_dir.resolve())).replace("\\", "/")
            except ValueError as exc:
                raise SourceError("Output tiles must be inside manifest base directory") from exc
            tile_entries.append(_manifest_tile_entry(tile_id, tile_row, tile_col, tile_bounds, tile_cols, tile_rows, resolution,
                                                     rel, raw, provenance["subsetSha256"], sources_used))

    source_meta = []
    for label, source in labeled:
        meta = SOURCE_BY_ID[label]
        source_meta.append({
            "id": label,
            "file": meta["name"],
            "url": meta["url"],
            "horizontalCRS": SOURCE_HORIZONTAL,
            "verticalDatum": SOURCE_VERTICAL,
            "nativeResolution": "1 m nominal (EPSG:6318 geographic)",
            "surveyDate": meta["surveyDate"],
            "boundsGeo": source.tile_bounds(),
            "bytesRead": source.reader.bytes_read,
            "rangeRequests": source.reader.requests,
        })
    manifest = {
        "format": "hiveterra-region-v1",
        "id": "lake-michigan-illinois-beach-tiles",
        "name": "Lake Michigan - Illinois Beach 2012 NCMP tiled region",
        "kind": kind,
        "units": "m",
        "horizontalCRS": TARGET,
        "horizontalCRSName": "NAD83(2011) / UTM zone 16N",
        "verticalDatum": SOURCE_VERTICAL,
        "verticalDatumName": "IGLD85 (metres)",
        "waterbody": WATERBODY,
        "baselineLevel": BASELINE,
        "baselineKind": "chart low-water datum (not observed water level)",
        "baselineSource": BASELINE_SOURCE,
        "origin": [west, north],
        "bounds": [west, south, east, north],
        "cellSize": resolution,
        "cols": cols,
        "rows": rows,
        "tileSize": {"cols": tile_cols, "rows": tile_rows},
        "tileGrid": {"cols": grid_cols, "rows": grid_rows},
        "semantics": {
            "cellType": {
                "0": "no-data (blocked, elevation must be null)",
                "1": "simulated terrain",
                "2": "prescribed reservoir (valid bed below baseline)",
            },
            "noDataCode": 0,
            "simulatedCode": 1,
            "reservoirCode": 2,
            "reservoirPolicy": f"Explicit offshore strip x in [{RESERVOIR_X[0]}, {RESERVOIR_X[1]}) m; every reservoir bed below {BASELINE:g} m IGLD85; no-data remains null and blocked.",
            "noFabricatedValues": True,
        },
        "levelsOfDetail": [
            {"id": "sim-20m", "cellSize": resolution, "downsampleFactor": 1, "role": "simulation", "simulationUsable": True},
            {"id": "render-40m", "cellSize": resolution * 2, "downsampleFactor": 2, "role": "render-only", "simulationUsable": False},
            {"id": "render-80m", "cellSize": resolution * 4, "downsampleFactor": 4, "role": "render-only", "simulationUsable": False},
        ],
        "provenance": {
            "product": PRODUCT,
            "attribution": f"OCM Partners, accessed {access_date}; USACE / JALBTCX, NOAA Office for Coastal Management; InPort 64447",
            "metadataURL": METADATA_URL,
            "indexURL": INDEX_URL,
            "license": "U.S. Government work; NOAA/OCM access constraints None; cite InPort 64447 and source credit",
            "surveyDates": "2012-09-02 to 2012-10-19 and 2013-11-05 to 2013-11-26 (product metadata)",
            "nativeResolution": "1 m bare-earth GeoTIFF tiles, NAD83(2011) geographic, IGLD85 metres",
            "sourceCRS": SOURCE_HORIZONTAL,
            "sourceVerticalDatum": SOURCE_VERTICAL,
            "targetHorizontalCRS": TARGET,
            "targetVerticalDatum": SOURCE_VERTICAL,
            "accessDate": access_date,
            "transform": f"scripts/import_coastal_tiles.py; horizontal EPSG:6318 -> EPSG:6345; average valid 1 m source pixel centres inside {resolution:g} m cells; no vertical datum shift; no interpolation or gap fill; source priority order preserved with overlap difference check; bounds {list(bounds)}",
            "importer": "scripts/import_coastal_tiles.py",
            "sourceTiles": source_meta,
            "sourceOverlapCheck": {
                "pixelsCompared": overlap_count,
                "maxAbsDifferenceM": round(overlap_max, 4),
                "meanAbsDifferenceM": round(overlap_sum / overlap_count, 4) if overlap_count else 0.0,
                "toleranceM": 1.0,
                "status": "valid source masks compared where they overlap" if overlap_count else "no overlapping valid source pixels in this region; source masks meet across the tile boundary with only valid contributors averaged",
            },
        },
        "coverage": {
            "status": "small verified regional extension",
            "regionBounds": [west, south, east, north],
            "sourceCoverage": "Two adjacent IL tiles (IL_01 and IL_02) of the pinned 2012 NCMP product cover this region across their adjacent valid masks; existing 20 m grid remains the known-good tile r0c0 fixture.",
            "northwardBlocker": "No pins for a contiguous next northern coastal strip: this product's Wisconsin tiles start near 44.1176 N while IL_01 ends near 42.4961 N; the gap is documented rather than filled or fabricated.",
            "reviewedAlternatives": [
                {
                    "product": "2020 USACE NCMP Topobathy Lidar DEM: Lake Michigan (IL, IN, MI, WI), InPort 71376",
                    "horizontalCRS": "EPSG:6345",
                    "verticalDatum": "EPSG:5609",
                    "nativeResolution": "1 m",
                    "status": "reviewed, not mixed into this 2012 manifest",
                },
                {
                    "product": "USGS 3DEP 1 m and 1/3 arc-second DEMs",
                    "horizontalCRS": "NAD83 UTM / geographic",
                    "verticalDatum": "NAVD88 metres",
                    "status": "reviewed; different vertical datum and acquisition dates, not silently mixed",
                },
                {
                    "product": "NOAA NCEI Bathymetry of Lake Michigan (1996), DOI 10.7289/V5B85627",
                    "horizontalCRS": "NAD83 geographic",
                    "verticalDatum": "Lake Michigan Low Water Datum / mean sea level in Grid Extract",
                    "nativeResolution": "3 arc-second (~90 m)",
                    "status": "reviewed; coarser offshore bathymetry with different datum semantics, not equated with 20 m topobathy",
                },
            ],
        },
        "tiles": tile_entries,
        "limits": "Illustrative regional terrain ingestion only; not a validated hydrodynamic or flood model, not for navigation or engineering decisions. Tiles are immutable; render LODs are derived descriptors and are not simulation input.",
        "accessDate": access_date,
    }
    manifest_bytes = (json.dumps(manifest, ensure_ascii=True, indent=2) + "\n").encode("utf-8")
    manifest_path.write_bytes(manifest_bytes)
    return manifest



def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--remote", action="store_true", help="Explicit bounded HTTP Range reads from pinned NOAA tile URLs")
    group.add_argument("--input-dir", type=Path, help="Directory containing pinned il/... GeoTIFFs")
    parser.add_argument("--confirm-datum", required=True, choices=[SOURCE_VERTICAL], help="Confirm product metadata: IGLD85 metres")
    parser.add_argument("--access-date", required=True)
    parser.add_argument("--output", type=Path, required=True, help="Output directory for new tile JSON files")
    parser.add_argument("--manifest", type=Path, required=True, help="Output regional manifest path")
    parser.add_argument("--existing-tile", type=Path, default=Path("HiveTerra/data/lake-michigan-illinois-beach.json"))
    args = parser.parse_args()
    if args.existing_tile and args.manifest.resolve() == Path(args.existing_tile).resolve():
        parser.error("Manifest must not overwrite the known-good fixture")
    readers = []
    try:
        for item in SOURCE_TILES:
            reader = UrlRangeReader(item["url"]) if args.remote else FileRangeReader(args.input_dir / item["name"])
            readers.append((item["id"], reader))
        manifest = export_region(readers, args.output, args.manifest, existing_tile=args.existing_tile, access_date=args.access_date)
        print(f"{args.manifest}: {len(manifest['tiles'])} tiles, {manifest['cols']} x {manifest['rows']} cells at {manifest['cellSize']} m; overlap compared {manifest['provenance']['sourceOverlapCheck']['pixelsCompared']} pixels")
    finally:
        for _, reader in readers:
            if isinstance(reader, FileRangeReader):
                reader.close()


if __name__ == "__main__":
    main()
