"""Standard-library checks for the HiveTerra solver prototype.

This does not verify the terrain model against measured Earth. It verifies
syntax and the documented grid format, and it exercises the same checks the
browser uses for input validation. The Python code is intentionally a small
port of the browser solver's validation contract; the browser files remain the
deployed implementation.
"""

import json
import math
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HIVETERRA = ROOT / "HiveTerra"


class TerrainFormatTests(unittest.TestCase):
    def setUp(self):
        self.data = json.loads((HIVETERRA / "data" / "synthetic-saddle.json").read_text())

    def validate(self, data):
        if not isinstance(data, dict):
            raise ValueError("Terrain JSON must be an object.")
        cols, rows = data.get("cols"), data.get("rows")
        if not isinstance(cols, int) or not isinstance(rows, int) or cols < 3 or rows < 3:
            raise ValueError("cols and rows must be integers of at least 3.")
        elevation = data.get("elevation")
        if not isinstance(elevation, list) or len(elevation) != cols * rows:
            raise ValueError("elevation must contain cols * rows entries.")
        cell_size = data.get("cellSize")
        if type(cell_size) not in (int, float) or not math.isfinite(cell_size) or cell_size <= 0:
            raise ValueError("cellSize must be positive.")
        mask = data.get("mask")
        if mask is not None and (not isinstance(mask, list) or len(mask) != cols * rows):
            raise ValueError("mask must contain cols * rows entries when provided.")
        if not all(type(v) in (float, int) and math.isfinite(v) for v in elevation):
            raise ValueError("elevation values must be finite.")
        values = list(elevation)
        inside = mask if mask is not None else [1] * (cols * rows)
        if any(type(v) is not int or v not in (0, 1) for v in inside):
            raise ValueError("mask entries must be 0 or 1.")
        if not any(v != 0 for v in inside):
            raise ValueError("Terrain has no cells inside the domain.")
        return cols, rows, cell_size, values, inside

    def test_synthetic_demo_is_labelled_and_valid(self):
        self.assertEqual(self.data["format"], "hiveterra-grid-v1")
        self.assertEqual(self.data["units"], "m")
        self.assertTrue(self.data["verticalDatum"])
        self.assertIn("synthetic", self.data["note"].lower())
        cols, rows, cell_size, elevation, inside = self.validate(self.data)
        self.assertEqual(cell_size, 100)
        self.assertEqual((cols, rows), (12, 8))
        self.assertEqual(len(elevation), 96)
        self.assertEqual(sum(inside), 96)

    def test_rejects_wrong_elevation_count(self):
        broken = dict(self.data)
        broken["elevation"] = self.data["elevation"][:-1]
        with self.assertRaises(ValueError):
            self.validate(broken)

    def test_rejects_empty_mask(self):
        broken = dict(self.data)
        broken["mask"] = [0] * (self.data["cols"] * self.data["rows"])
        with self.assertRaises(ValueError):
            self.validate(broken)

    def test_js_assets_have_required_identifiers(self):
        solver = (HIVETERRA / "solver.js").read_text()
        app = (HIVETERRA / "app.js").read_text()
        for needle in ("createSimulation", "function validate", "setTarget", "setLevel", "reset", "step"):
            self.assertIn(needle, solver)
        for needle in ("hiveterra-grid-v1", "targetLevel", "riseRate", "playback", "depth", "speed", "scenarioPreset", "scenarioNote", "ice-melt"):
            self.assertIn(needle, app)
        tiles = (HIVETERRA / "terrain-tiles.js").read_text()
        for needle in ("validateManifest", "compareOverlap", "checkSeams", "createLoader", "LOD_NOT_SIMULATION", "CHECKSUM_MISMATCH"):
            self.assertIn(needle, tiles)
        regions = (HIVETERRA / "regions.html").read_text()
        for needle in ("productReadout", "checksumReadout", "seamReadout", "coverageDetails", "terrain-tiles.js"):
            self.assertIn(needle, regions)
        hydro_core = (HIVETERRA / "hydro-core.js").read_text()
        for needle in ("HiveTerraHydro", "hllFlux", "cfl", "createTank", "wetTolerance", "roundoffClipped", "instability", "sill-overflow", "shallow-beach"):
            self.assertIn(needle, hydro_core)
        hydro_lab = (HIVETERRA / "hydro-lab" / "index.html").read_text()
        for needle in ("tankCanvas", "tank", "resolution", "elapsedReadout", "volumeReadout", "hydro-core.js", "hydro-lab.js"):
            self.assertIn(needle, hydro_lab)
        hydro_js = (HIVETERRA / "hydro-lab" / "hydro-lab.js").read_text()
        for needle in ("actual computed velocity", "hu/h", "closed-wall residual", "advanceTo", "synthetic educational"):
            self.assertIn(needle, hydro_js)
        hydro_terrain = (HIVETERRA / "hydro-terrain.js").read_text()
        for needle in ("HiveTerraHydroTerrain", "sha256Hex", "computeSubsetSha256", "adaptTerrainTile", "buildSnapshot", "hiveterra-hydro-snapshot-v1", "UNDER_RESOLVED_WET_DRY_FRONT", "EPSG:5609", "EPSG:6345", "LOCAL_MAPPING"):
            self.assertIn(needle, hydro_terrain)
        measured_html = (HIVETERRA / "measured-hydro-lab" / "index.html").read_text()
        for needle in ("tankCanvas", "tile", "scenario", "boundaryMode", "targetLevel", "riseRate", "volumeReadout", "hydro-terrain.js", "measured-hydro-lab.js"):
            self.assertIn(needle, measured_html)
        measured_js = (HIVETERRA / "measured-hydro-lab" / "measured-hydro-lab.js").read_text()
        for needle in ("getSnapshot", "advanceTo", "currentReservoirLevelIgld85", "actual computed velocity", "SNAPSHOT_FORMAT"):
            self.assertIn(needle, measured_js)
        index_html = (HIVETERRA / "index.html").read_text()
        self.assertIn('href="hydro-lab/"', index_html)
        self.assertIn('href="measured-hydro-lab/"', index_html)
        landscape_html = (HIVETERRA / "landscape" / "index.html").read_text()
        for needle in ("waterMode", "livingScenario", "livingBoundary", "livingTarget", "livingRate", "livingPlayback", "livingCadence", "livingRun", "livingStep", "livingReset", "livingReadout", "hydro-core.js", "hydro-terrain.js"):
            self.assertIn(needle, landscape_html)
        living_src = (ROOT / "experiments" / "landscape" / "src" / "living.mjs").read_text()
        for needle in ("hiveterra-hydro-snapshot-v1", "adaptHydroSnapshot", "createSnapshotGate", "createLivingStepper", "LIVING_QUANTUM_SECONDS", "stale-elapsed", "stale-generation"):
            self.assertIn(needle, living_src)
        living_test = (ROOT / "experiments" / "landscape" / "test" / "living.test.mjs").read_text()
        for needle in ("stale-elapsed", "boundaryIn", "no-data", "Canvas2D fallback"):
            self.assertIn(needle, living_test)


if __name__ == "__main__":
    unittest.main()
