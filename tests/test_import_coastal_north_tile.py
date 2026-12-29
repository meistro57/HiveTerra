"""Offline stdlib tests for Mission 007 datum-safe tiled coastal importer."""
import hashlib
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest
import zlib

ROOT = Path(__file__).resolve().parent.parent


def load_importer():
    spec = importlib.util.spec_from_file_location("import_coastal_tiles", ROOT / "scripts/import_coastal_north_tile.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def write_synthetic_tiled_geotiff(
    path,
    *,
    width=128,
    height=128,
    tile_size=64,
    x0=-87.82,
    y0=42.46,
    dx=0.0003,
    dy=0.0003,
    geog_epsg=6318,
    nodata=-9999.0,
    fill_fn=None,
):
    """Create a valid minimal tiled float32 deflate GeoTIFF using only stdlib."""
    tx_cnt = width // tile_size
    ty_cnt = height // tile_size
    tile_blobs = []
    for ty in range(ty_cnt):
        for tx in range(tx_cnt):
            vals = []
            for r in range(tile_size):
                py = ty * tile_size + r
                lat = y0 - (py + 0.5) * dy
                for c in range(tile_size):
                    px = tx * tile_size + c
                    lon = x0 + (px + 0.5) * dx
                    vals.append(float(fill_fn(lat, lon, px, py)) if fill_fn else 173.0)
            raw = struct.pack(f"<{len(vals)}f", *vals)
            tile_blobs.append(zlib.compress(raw))

    # Layout: 8-byte header | IFD | external tag arrays | compressed tiles
    num_tags = 14
    ifd_off = 8
    ifd_size = 2 + num_tags * 12 + 4
    cursor = ifd_off + ifd_size

    def alloc(blob):
        nonlocal cursor
        off = cursor
        cursor += len(blob)
        if cursor % 2:
            cursor += 1
        return off, blob

    ext = []

    def add_ext(blob):
        off, b = alloc(blob)
        ext.append((off, b))
        return off

    scale_off = add_ext(struct.pack("<3d", dx, dy, 0.0))
    tie_off = add_ext(struct.pack("<6d", 0.0, 0.0, 0.0, x0, y0, 0.0))
    geokeys = struct.pack("<8H", 1, 1, 0, 1, 2048, 0, 1, geog_epsg)
    geokey_off = add_ext(geokeys)
    nodata_bytes = f"{nodata}\x00".encode("ascii")
    nodata_off = add_ext(nodata_bytes)

    n_tiles = len(tile_blobs)
    tile_offsets_off = add_ext(b"\x00" * (n_tiles * 4))
    tile_counts_off = add_ext(b"\x00" * (n_tiles * 4))

    tile_offs = []
    tile_cnts = []
    for blob in tile_blobs:
        off = add_ext(blob)
        tile_offs.append(off)
        tile_cnts.append(len(blob))

    # Assemble file buffer
    buf = bytearray(cursor)
    buf[0:8] = struct.pack("<2sHI", b"II", 42, ifd_off)

    tags = [
        (256, 4, 1, width),
        (257, 4, 1, height),
        (258, 3, 1, 32),
        (259, 3, 1, 8),       # DEFLATE
        (317, 3, 1, 1),       # no predictor
        (322, 4, 1, tile_size),
        (323, 4, 1, tile_size),
        (324, 4, n_tiles, tile_offsets_off),
        (325, 4, n_tiles, tile_counts_off),
        (339, 3, 1, 3),       # IEEE float
        (33550, 12, 3, scale_off),
        (33922, 12, 6, tie_off),
        (34735, 3, 8, geokey_off),
        (42113, 2, len(nodata_bytes), nodata_off),
    ]
    tags.sort(key=lambda t: t[0])
    struct.pack_into("<H", buf, ifd_off, len(tags))
    for i, (tag, typ, cnt, val) in enumerate(tags):
        struct.pack_into("<HHII", buf, ifd_off + 2 + i * 12, tag, typ, cnt, val)
    struct.pack_into("<I", buf, ifd_off + 2 + len(tags) * 12, 0)

    for off, blob in ext:
        buf[off:off + len(blob)] = blob
    buf[tile_offsets_off:tile_offsets_off + n_tiles * 4] = struct.pack(f"<{n_tiles}I", *tile_offs)
    buf[tile_counts_off:tile_counts_off + n_tiles * 4] = struct.pack(f"<{n_tiles}I", *tile_cnts)

    Path(path).write_bytes(bytes(buf))
    return Path(path)


class CoastalTilesImporterTests(unittest.TestCase):
    def setUp(self):
        self.mod = load_importer()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)

    def test_committed_manifest_tiles_checksums_and_real_seam(self):
        manifest_path = ROOT / "HiveTerra/data/coastal-tiles/manifest.json"
        m = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(m["format"], "hiveterra-tileset-v1")
        self.assertEqual(m["horizontalCRS"], "EPSG:6345")
        self.assertEqual(m["verticalDatum"], "EPSG:5609")
        self.assertEqual(m["simulationLod"], 0)
        self.assertEqual(len(m["tiles"]), 2)
        self.assertGreaterEqual(len(m["coverageBlockers"]), 1)

        loaded_sim = []
        for t in m["tiles"]:
            sim_path = ROOT / "HiveTerra/data" / t["simulation"]["file"]
            raw_bytes = sim_path.read_bytes()
            self.assertEqual(len(raw_bytes), t["simulation"]["bytes"])
            self.assertEqual(hashlib.sha256(raw_bytes).hexdigest(), t["simulation"]["sha256"])
            data = json.loads(raw_bytes.decode("utf-8"))
            self.assertEqual(self.mod.subset_sha256(data["elevation"], data["cellType"]), t["subsetSha256"])
            loaded_sim.append(data)

            # Verify render LOD 1 preview exists, matches checksum, and preserves no-data honestly.
            lod1 = [r for r in t["renderLods"] if r["lod"] == 1][0]
            lod1_path = ROOT / "HiveTerra/data" / lod1["file"]
            lod1_bytes = lod1_path.read_bytes()
            self.assertEqual(len(lod1_bytes), lod1["bytes"])
            self.assertEqual(hashlib.sha256(lod1_bytes).hexdigest(), lod1["sha256"])
            lod1_data = json.loads(lod1_bytes.decode("utf-8"))
            self.assertEqual(lod1_data["format"], "hiveterra-render-lod-v1")
            self.assertEqual(lod1_data["cellSize"], 40.0)

        seam = self.mod.check_seam(loaded_sim[0], loaded_sim[1])
        self.assertEqual(seam["seamNorthing"], 4698400.0)
        self.assertEqual(seam["validPairs"], 60)
        self.assertEqual(seam["reservoirPairs"], 2)
        self.assertEqual(seam, m["seamChecks"][0])

    def test_offline_tiled_export_determinism_nodata_and_seam(self):
        # Gentle east-sloping synthetic coast with an explicit no-data hole (never fabricated).
        def fill(lat, lon, px, py):
            if 55 <= px <= 58 and 55 <= py <= 58:
                return -9999.0
            return 178.0 - (lon - (-87.82)) * 220.0

        tif = write_synthetic_tiled_geotiff(self.dir / "synth.tif", fill_fn=fill)
        out_a = self.dir / "a.json"
        out_b = self.dir / "b.json"
        bounds_s = (433400.0, 4697400.0, 434600.0, 4698400.0)
        res_s = (434560.0, 4697400.0, 434600.0, 4698400.0)
        bounds_n = (433400.0, 4698400.0, 434600.0, 4699400.0)
        res_n = (434560.0, 4698400.0, 434600.0, 4699400.0)

        a = self.mod.export_tile(
            tif, out_a, tile_id="s", name="Synth South", bounds=bounds_s, reservoir=res_s,
            access_date="2026-12-29", confirm_datum="EPSG:5609", kind="synthetic", subsamples=2
        )
        b = self.mod.export_tile(
            tif, out_b, tile_id="s", name="Synth South", bounds=bounds_s, reservoir=res_s,
            access_date="2026-12-29", confirm_datum="EPSG:5609", kind="synthetic", subsamples=2
        )
        self.assertEqual(a["fileSha256"], b["fileSha256"])
        self.assertEqual(a["data"]["provenance"]["subsetSha256"], b["data"]["provenance"]["subsetSha256"])

        north = self.mod.export_tile(
            tif, self.dir / "n.json", tile_id="n", name="Synth North", bounds=bounds_n, reservoir=res_n,
            access_date="2026-12-29", confirm_datum="EPSG:5609", kind="synthetic", subsamples=2
        )
        seam = self.mod.check_seam(a["data"], north["data"], max_allowed_jump_m=0.5)
        self.assertLess(seam["rmsDiffMeters"], 0.1)

        # Downsampling preserves all-nodata 2x2 blocks as None without fabricating elevations.
        lod = self.mod.downsample_lod(
            [None, None, 175.0, 175.0, None, None, 175.0, 175.0],
            [0, 0, 1, 1, 0, 0, 1, 1],
            4, 2, factor=2
        )
        self.assertEqual(lod["elevation"], [None, 175.0])
        self.assertEqual(lod["cellType"], [0, 1])

    def test_rejects_wrong_crs_datum_overwrite_and_dry_reservoir(self):
        bad_crs = write_synthetic_tiled_geotiff(self.dir / "wgs84.tif", geog_epsg=4326)
        bounds = (433400.0, 4697400.0, 434600.0, 4698400.0)
        res = (434560.0, 4697400.0, 434600.0, 4698400.0)
        with self.assertRaisesRegex(ValueError, "EPSG:6318"):
            self.mod.export_tile(
                bad_crs, self.dir / "x.json", tile_id="x", name="x", bounds=bounds, reservoir=res,
                access_date="2026-12-29", confirm_datum="EPSG:5609", kind="synthetic", subsamples=1
            )
        good_tif = write_synthetic_tiled_geotiff(self.dir / "dry.tif", fill_fn=lambda *_: 180.0)
        with self.assertRaisesRegex(ValueError, "EPSG:5609"):
            self.mod.export_tile(
                good_tif, self.dir / "x.json", tile_id="x", name="x", bounds=bounds, reservoir=res,
                access_date="2026-12-29", confirm_datum="NAVD88", kind="synthetic", subsamples=1
            )
        with self.assertRaisesRegex(ValueError, "below"):
            self.mod.export_tile(
                good_tif, self.dir / "x.json", tile_id="x", name="x", bounds=bounds, reservoir=res,
                access_date="2026-12-29", confirm_datum="EPSG:5609", kind="synthetic", subsamples=1
            )
        with self.assertRaisesRegex(ValueError, "overwrite"):
            self.mod.export_tile(
                good_tif, good_tif, tile_id="x", name="x", bounds=bounds, reservoir=res,
                access_date="2026-12-29", confirm_datum="EPSG:5609", kind="synthetic", subsamples=1
            )


if __name__ == "__main__":
    unittest.main()
