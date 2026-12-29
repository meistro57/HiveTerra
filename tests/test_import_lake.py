"""Offline GDAL import tests; require system python3-gdal and python3-numpy."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

try:
    from osgeo import gdal, osr
    import numpy as np
except ImportError:
    gdal = None

ROOT=Path(__file__).resolve().parent.parent

@unittest.skipUnless(gdal is not None, "GDAL Python / NumPy optional; use system Python with python3-gdal")
class ImportLakeTests(unittest.TestCase):
    def setUp(self):
        spec=importlib.util.spec_from_file_location("import_lake",ROOT/"scripts/import_lake_michigan.py")
        self.module=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)
    def raster(self, epsg=6318, dry=False):
        p=self.path/"synthetic.tif"
        ds=gdal.GetDriverByName("GTiff").Create(str(p),500,300,1,gdal.GDT_Float32)
        s=osr.SpatialReference();s.ImportFromEPSG(epsg)
        ds.SetProjection(s.ExportToWkt())
        ds.SetGeoTransform((-87.83,0.0001,0,42.45,0,-0.0001))
        band=ds.GetRasterBand(1);band.SetNoDataValue(-9999)
        z=np.full((300,500),180 if dry else 172,dtype=np.float32)
        band.WriteArray(z);band.FlushCache();ds=None
        return p
    def test_offline_projected_export_and_reproducible_hash(self):
        source=self.raster()
        file1,file2=self.path/"a.json",self.path/"b.json"
        a=self.module.export_grid(source,file1,access_date="2026-12-29",kind="synthetic")
        b=self.module.export_grid(source,file2,access_date="2026-12-29",kind="synthetic")
        self.assertEqual(a,b)
        self.assertEqual(a["kind"],"synthetic")
        self.assertEqual(a["cellType"].count(2),100)
        self.assertEqual(a["cellType"].count(0),0)
        self.assertEqual(a["cellSize"],20)
        self.assertEqual(json.loads(file1.read_text()),a)
        self.assertNotEqual(file1.resolve(),source.resolve())
    def test_rejects_datum_incompatible_horizontal_source(self):
        with self.assertRaisesRegex(ValueError,"EPSG:6318"):
            self.module.export_grid(self.raster(4326),self.path/"bad.json",access_date="2026-12-29",kind="synthetic")
    def test_rejects_dry_reservoir(self):
        with self.assertRaisesRegex(ValueError,"below-baseline"):
            self.module.export_grid(self.raster(dry=True),self.path/"bad.json",access_date="2026-12-29",kind="synthetic")
    def test_rejects_overwriting_source_and_unaligned_extent(self):
        source=self.raster()
        with self.assertRaisesRegex(ValueError,"overwrite"):
            self.module.export_grid(source,source,access_date="2026-12-29",kind="synthetic")
        with self.assertRaisesRegex(ValueError,"exact square"):
            self.module.export_grid(source,self.path/"bad.json",bounds=(433401.,4697400.,434600.,4698400.),access_date="2026-12-29",kind="synthetic")

if __name__=="__main__":
    unittest.main()
