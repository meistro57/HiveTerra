"""Offline tests for scripts/import_earth_imagery.py and committed NASA Blue Marble assets."""
from __future__ import annotations

import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

from PIL import Image

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))
import import_earth_imagery as importer  # noqa: E402

IMAGERY_DIR = REPO_ROOT / "HiveTerra" / "data" / "earth-imagery"


class EarthImageryImporterTests(unittest.TestCase):
    def test_committed_manifest_and_all_tile_checksums_match(self) -> None:
        manifest_path = IMAGERY_DIR / "manifest.json"
        self.assertTrue(manifest_path.exists(), "Committed Earth imagery manifest must exist")
        m = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(m["format"], "hiveterra-earth-imagery-v1")
        self.assertEqual(m["projection"], "EPSG:4326")
        self.assertEqual(m["horizontalCRS"], "WGS84")
        self.assertTrue(m["visualOnly"])
        self.assertIn("NASA", m["attribution"])
        self.assertIn("Public Domain", m["license"])

        # Verify offline baseline
        base_file = IMAGERY_DIR / m["base"]["file"]
        self.assertTrue(base_file.exists())
        base_bytes = base_file.read_bytes()
        self.assertEqual(len(base_bytes), m["base"]["bytes"])
        self.assertEqual(hashlib.sha256(base_bytes).hexdigest(), m["base"]["sha256"])

        # Verify LOD 1 (32 global tiles) and LOD 2 (6 Great Lakes corridor tiles)
        self.assertEqual(len(m["levels"]), 2)
        lod1, lod2 = m["levels"][0], m["levels"][1]
        self.assertEqual(len(lod1["tiles"]), 32)
        self.assertEqual(len(lod2["tiles"]), 6)

        total_bytes = len(base_bytes)
        for lvl in m["levels"]:
            for tile in lvl["tiles"]:
                tile_path = IMAGERY_DIR / tile["file"]
                self.assertTrue(tile_path.exists(), f"Missing tile {tile['file']}")
                raw = tile_path.read_bytes()
                self.assertEqual(len(raw), tile["bytes"], f"Byte mismatch for {tile['file']}")
                self.assertEqual(
                    hashlib.sha256(raw).hexdigest(),
                    tile["sha256"],
                    f"SHA-256 mismatch for {tile['file']}",
                )
                total_bytes += len(raw)

        self.assertEqual(total_bytes, m["totalBytes"])
        # Bounded repository payload check (< 2.5 MiB total)
        self.assertLess(total_bytes, 2_500_000)

    def test_offline_deterministic_tiling_and_bounds(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            src_img = Image.new("RGB", (512, 256), (24, 62, 110))
            for y in range(64, 192):
                for x in range(120, 380):
                    src_img.putpixel((x, y), (60 + (x % 90), 110 + (y % 60), 50))
            lod2_fake = {
                (r, c): Image.new("RGB", (512, 512), (45, 95, 55))
                for r in range(4, 6)
                for c in range(9, 12)
            }
            out1 = tmp_path / "run1"
            out2 = tmp_path / "run2"
            m1 = importer.build_asset_pack(src_img, out1, lod2_tiles_images=lod2_fake, access_date="2026-12-29")
            m2 = importer.build_asset_pack(src_img, out2, lod2_tiles_images=lod2_fake, access_date="2026-12-29")

            self.assertEqual(m1["base"]["sha256"], m2["base"]["sha256"])
            self.assertEqual(
                [t["sha256"] for t in m1["levels"][0]["tiles"]],
                [t["sha256"] for t in m2["levels"][0]["tiles"]],
            )
            self.assertEqual(m1["levels"][1]["bounds"], [-99.0, 36.0, -72.0, 54.0])

    def test_rejects_invalid_aspect_ratio_and_overwrite_guard(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            bad = Image.new("RGB", (300, 300), (10, 20, 30))
            with self.assertRaises(ValueError):
                importer.build_asset_pack(bad, tmp_path / "out")

            in_file = tmp_path / "world.png"
            Image.new("RGB", (512, 256), (10, 20, 30)).save(in_file)
            with self.assertRaises(SystemExit):
                importer.main(["--input", str(in_file), "--output", str(tmp_path)])


if __name__ == "__main__":
    unittest.main()
