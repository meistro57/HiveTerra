"""Offline tests of the exact bounded GEBCO DAP subset importer."""
import hashlib
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

ROOT=Path(__file__).resolve().parent.parent
spec=importlib.util.spec_from_file_location("import_gebco",ROOT/"scripts/import_gebco_globe.py")
imp=importlib.util.module_from_spec(spec);spec.loader.exec_module(imp)

def fixture():
    rows=["Dataset { Grid { ARRAY:", "Int16 elevation[lat = 360][lon = 720];", "} }",
          "elevation.elevation[360][720]"]
    for y in range(imp.ROWS):
        rows.append(f"[{y}], "+", ".join(str(y+x-500) for x in range(imp.COLS)))
    rows+=["elevation.lat[360]",", ".join(str(imp.LAT0+y*imp.STEP) for y in range(imp.ROWS)),
           "elevation.lon[720]",", ".join(str(imp.LON0+x*imp.STEP) for x in range(imp.COLS))]
    return "\n".join(rows)

class GlobeImporterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.data=fixture()
    def test_export_deterministic_signed_samples_and_manifest(self):
        with tempfile.TemporaryDirectory() as d:
            a=imp.export(self.data,Path(d)/"a")
            b=imp.export(self.data,Path(d)/"b")
            self.assertEqual(a,b)
            self.assertEqual(a["rows"],360);self.assertEqual(a["cols"],720)
            payload=b"".join((Path(d)/"a"/c["file"]).read_bytes() for c in a["chunks"])
            self.assertEqual(len(payload),518400)
            self.assertEqual(hashlib.sha256(payload).hexdigest(),a["sha256"])
    def test_rejects_shape_order_and_missing_sentinel(self):
        for wrong in (self.data.replace("lat = 360","lat = 361",1),
                      self.data.replace("[1],","[2],",1),
                      self.data.replace("-500, -499","-32768, -499",1),
                      self.data.replace(str(imp.LON0),str(imp.LON0+0.5),1)):
            with self.assertRaises(ValueError):imp.parse(wrong)
    def test_committed_manifest_hash(self):
        root=ROOT/"HiveTerra/data/globe"
        m=json.loads((root/"manifest.json").read_text())
        payload=b"".join((root/c["file"]).read_bytes() for c in m["chunks"])
        self.assertEqual(hashlib.sha256(payload).hexdigest(),m["sha256"])

if __name__=="__main__":unittest.main()
