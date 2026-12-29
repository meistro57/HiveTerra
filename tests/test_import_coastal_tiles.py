"""Stdlib-only tests for the Mission 007 tiled regional importer and fixtures."""
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import struct
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "HiveTerra" / "data"
SPEC = importlib.util.spec_from_file_location("import_coastal_tiles", ROOT / "scripts" / "import_coastal_tiles.py")
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class FakeReader:
    def __init__(self):
        self.bytes_read = 0
        self.requests = 0


class FakeSource:
    def __init__(self, reader, label):
        self.reader = reader
        self.label = label
        region = MODULE.BOUNDS
        corners = [MODULE.utm_to_latlon(x, y) for x in (region[0], region[2]) for y in (region[1], region[3])]
        self.lon0 = min(c[1] for c in corners) - 0.0001
        self.lat0 = max(c[0] for c in corners) + 0.0001
        self.scale_x = 8.99928e-6
        self.scale_y = 8.99928e-6
        self.width = int(math.ceil((max(c[1] for c in corners) - self.lon0) / self.scale_x)) + 4
        self.height = int(math.ceil((self.lat0 - min(c[0] for c in corners)) / self.scale_y)) + 4
        self.nodata = MODULE.NODATA
        self.tile_w = 64
        self.tile_h = 64
        self.tiles_across = (self.width + self.tile_w - 1) // self.tile_w
        self.tiles_down = (self.height + self.tile_h - 1) // self.tile_h

    def tile_bounds(self):
        return [self.lon0, self.lat0 - self.height * self.scale_y, self.lon0 + self.width * self.scale_x, self.lat0]

    def blocks_for_pixel_rect(self, col0, row0, col1, row1):
        bx0 = max(0, col0 // self.tile_w)
        bx1 = min(self.tiles_across - 1, col1 // self.tile_w)
        by0 = max(0, row0 // self.tile_h)
        by1 = min(self.tiles_down - 1, row1 // self.tile_h)
        for by in range(by0, by1 + 1):
            for bx in range(bx0, bx1 + 1):
                yield bx, by

    def decode_block(self, bx, by):
        rows = []
        for local_r in range(self.tile_h):
            grow = by * self.tile_h + local_r
            row = []
            for local_c in range(self.tile_w):
                gcol = bx * self.tile_w + local_c
                if grow >= self.height or gcol >= self.width:
                    row.append(self.nodata)
                    continue
                lon = self.lon0 + (gcol + 0.5) * self.scale_x
                lat = self.lat0 - (grow + 0.5) * self.scale_y
                x, y = MODULE.latlon_to_utm(lat, lon)
                if 434430 < x < 434470 and 4697480 < y < 4697520:
                    row.append(self.nodata)
                else:
                    row.append(180.0 - 0.004 * (x - 433400.0) - 0.0002 * (y - 4694400.0))
            rows.append(tuple(row))
        return rows


def encode_predictor3_row(values, width):
    floats = struct.pack("<" + "f" * len(values), *values)
    plane0 = bytearray(width)
    plane1 = bytearray(width)
    plane2 = bytearray(width)
    plane3 = bytearray(width)
    for c in range(width):
        b0, b1, b2, b3 = floats[c * 4:c * 4 + 4]
        plane0[c] = b3
        plane1[c] = b2
        plane2[c] = b1
        plane3[c] = b0
    combined = bytearray(plane0 + plane1 + plane2 + plane3)
    raw = bytearray(len(combined))
    previous = 0
    for i, value in enumerate(combined):
        raw[i] = (value - previous) & 255
        previous = value
    return bytes(raw)


class CoastalTileFixtureTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((DATA / "lake-michigan-region.json").read_text())

    def test_committed_manifest_and_tiles_are_consistent(self):
        m = self.manifest
        self.assertEqual(m["format"], "hiveterra-region-v1")
        self.assertEqual(m["horizontalCRS"], "EPSG:6345")
        self.assertEqual(m["verticalDatum"], "EPSG:5609")
        self.assertEqual(m["baselineLevel"], 176.0)
        self.assertEqual(m["bounds"], [433400.0, 4694400.0, 434600.0, 4698400.0])
        self.assertEqual(m["tileGrid"], {"cols": 1, "rows": 4})
        self.assertEqual(m["tileSize"], {"cols": 60, "rows": 50})
        self.assertEqual(m["semantics"]["noFabricatedValues"], True)
        self.assertTrue(any(lod["role"] == "simulation" and lod["simulationUsable"] for lod in m["levelsOfDetail"]))
        self.assertTrue(all(not lod["simulationUsable"] for lod in m["levelsOfDetail"] if lod["role"] == "render-only"))
        self.assertIn("northwardBlocker", m["coverage"])
        self.assertEqual(len(m["coverage"]["reviewedAlternatives"]), 3)
        self.assertTrue(all(src["url"].startswith("https://") for src in m["provenance"]["sourceTiles"]))
        self.assertEqual([entry["id"] for entry in m["tiles"]], ["r0c0", "r1c0", "r2c0", "r3c0"])
        for entry in m["tiles"]:
            path = DATA / entry["file"]
            raw = path.read_bytes()
            self.assertEqual(len(raw), entry["bytes"])
            self.assertEqual(hashlib.sha256(raw).hexdigest(), entry["sha256"])
            tile = json.loads(raw.decode("utf-8"))
            self.assertEqual(tile["format"], "hiveterra-grid-v2")
            self.assertEqual(tile["horizontalCRS"], "EPSG:6345")
            self.assertEqual(tile["verticalDatum"], "EPSG:5609")
            self.assertEqual(tile["cols"], 60)
            self.assertEqual(tile["rows"], 50)
            self.assertEqual(tile["cellSize"], 20.0)
            self.assertEqual([tile["origin"][0], tile["origin"][1] - 1000.0], [entry["bounds"][0], entry["bounds"][1]])
            self.assertEqual(entry["bounds"][2] - entry["bounds"][0], 1200.0)
            self.assertEqual(entry["bounds"][3] - entry["bounds"][1], 1000.0)
            self.assertEqual(MODULE._subset_digest(tile["elevation"], tile["cellType"]), entry["subsetSha256"])
            self.assertEqual(MODULE._subset_digest(tile["elevation"], tile["cellType"]), tile["provenance"]["subsetSha256"])
            for value, kind in zip(tile["elevation"], tile["cellType"]):
                self.assertIn(kind, (0, 1, 2))
                if kind == 0:
                    self.assertIsNone(value)
                else:
                    self.assertTrue(math.isfinite(value))
                if kind == 2:
                    self.assertLess(value, 176.0)
            self.assertGreater(tile["cellType"].count(2), 0)
            self.assertGreater(tile["cellType"].count(1), 0)
        self.assertEqual(self.manifest["tiles"][0]["subsetSha256"], "d9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335")
        self.assertGreaterEqual(self.manifest["provenance"]["sourceOverlapCheck"]["pixelsCompared"], 0)
        self.assertTrue(self.manifest["provenance"]["sourceOverlapCheck"]["status"])
        self.assertLessEqual(self.manifest["provenance"]["sourceOverlapCheck"]["maxAbsDifferenceM"], 1.0)

    def test_new_tiles_are_contiguous_with_bounded_edge_steps(self):
        tiles = [json.loads((DATA / entry["file"]).read_text()) for entry in self.manifest["tiles"]]
        for upper, lower in zip(tiles, tiles[1:]):
            steps = []
            for c in range(60):
                a = upper["elevation"][49 * 60 + c]
                b = lower["elevation"][c]
                if a is not None and b is not None:
                    steps.append(abs(a - b))
            self.assertTrue(steps)
            self.assertLess(max(steps), 5.0)
        first_new = tiles[1]
        self.assertEqual(first_new["elevation"][0], 178.3661)
        self.assertEqual(first_new["provenance"]["sourceTiles"], ["il/2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif"])
        self.assertIn("il/2012_NCMP_IL_Michigan_02_BareEarth_1mGrid.tif", tiles[3]["provenance"]["sourceTiles"])

    def test_predictor_decode_round_trips_known_floats(self):
        values = [179.30947875976562, 180.0374298095703, 175.0, -3.4028234663852886e38]
        raw = encode_predictor3_row(values, len(values))
        source = MODULE.TiffSource.__new__(MODULE.TiffSource)
        source.tile_w = len(values)
        decoded = source._decode_row(raw, 0)
        for expected, actual in zip(values, decoded):
            if abs(expected) > 1e30:
                self.assertEqual(actual, expected)
            else:
                self.assertAlmostEqual(actual, expected, places=4)

    def test_bounds_guard_and_existing_fixture_digest(self):
        existing = json.loads((DATA / "lake-michigan-illinois-beach.json").read_text())
        self.assertEqual(MODULE._subset_digest(existing["elevation"], existing["cellType"]), existing["provenance"]["subsetSha256"])
        with self.assertRaisesRegex(MODULE.SourceError, "outside supported"):
            MODULE._validate_bounds((420000.0, 4694400.0, 434600.0, 4698400.0), 20.0, 60, 50)
        with self.assertRaisesRegex(MODULE.SourceError, "exact multiples"):
            MODULE._validate_bounds(MODULE.BOUNDS, 20.0, 59, 50)
        with self.assertRaisesRegex(MODULE.SourceError, "exact square"):
            MODULE._validate_bounds((433400.0, 4694400.0, 434609.0, 4698400.0), 20.0, 60, 50)

    def test_fake_source_export_is_deterministic(self):
        original = MODULE.TiffSource
        MODULE.TiffSource = FakeSource
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                sources1 = [("il-01", FakeReader())]
                sources2 = [("il-01", FakeReader())]
                manifest1 = MODULE.export_region(
                    sources1, root / "a" / "tiles", root / "a" / "manifest.json",
                    bounds=(434400.0, 4697400.0, 434600.0, 4697600.0), resolution=20.0,
                    tile_cols=10, tile_rows=5, access_date="2026-12-29", kind="synthetic"
                )
                manifest2 = MODULE.export_region(
                    sources2, root / "b" / "tiles", root / "b" / "manifest.json",
                    bounds=(434400.0, 4697400.0, 434600.0, 4697600.0), resolution=20.0,
                    tile_cols=10, tile_rows=5, access_date="2026-12-29", kind="synthetic"
                )
                self.assertEqual(manifest1, manifest2)
                self.assertEqual((root / "a" / "manifest.json").read_bytes(), (root / "b" / "manifest.json").read_bytes())
                for entry in manifest1["tiles"]:
                    self.assertEqual((root / "a" / entry["file"]).read_bytes(), (root / "b" / entry["file"]).read_bytes())
                self.assertEqual(manifest1["tileGrid"], {"cols": 1, "rows": 2})
                self.assertTrue(any(kind == 0 for entry in manifest1["tiles"] for kind in json.loads((root / "a" / entry["file"]).read_text())["cellType"]))
                self.assertTrue(all(entry["sha256"] == hashlib.sha256((root / "a" / entry["file"]).read_bytes()).hexdigest() for entry in manifest1["tiles"]))
        finally:
            MODULE.TiffSource = original


if __name__ == "__main__":
    unittest.main()
