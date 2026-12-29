#!/usr/bin/env python3
"""Reproducible NOAA 64447 coastal subset: local GeoTIFF or explicit ranged fetch.

Requires GDAL's Python bindings and NumPy (Debian: python3-gdal python3-numpy).
No credentials, no automatic bulk download; no vertical datum conversion.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import tempfile
from datetime import date

import numpy as np
from osgeo import gdal, osr

gdal.UseExceptions()
osr.UseExceptions()

SOURCE = "https://coast.noaa.gov/htdata/raster5/elevation/USACE_Lake_Mich_DEM_2012_9265/il/2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif"
METADATA = "https://www.fisheries.noaa.gov/inport/item/64447"
BASELINE = "https://www.tidesandcurrents.noaa.gov/gldatums.html"
VERTICAL = "EPSG:5609"
HORIZONTAL = "EPSG:6318"
TARGET = "EPSG:6345"
BOUNDS = (433400., 4697400., 434600., 4698400.)
RESERVOIR = (434560., 4697400., 434600., 4698400.)
NODATA = -9999.
MAX_DEST_CELLS = 250000

def check_extent(bounds, resolution):
    if not all(math.isfinite(x) for x in bounds) or not math.isfinite(resolution) or resolution <= 0:
        raise ValueError("Finite bounds and positive resolution required")
    west, south, east, north = bounds
    cols, rows = (east-west)/resolution, (north-south)/resolution
    if min(cols, rows) < 3 or not cols.is_integer() or not rows.is_integer() or cols*rows > MAX_DEST_CELLS:
        raise ValueError("Bounds must define 3+ exact square cells per axis, <= 250,000 total")
    # Keep this specialized importer confined to the documented small coastal tile.
    if west < 431000 or east > 436000 or south < 4695000 or north > 4704000:
        raise ValueError("Region outside the supported Illinois Beach tile area")
    return int(cols), int(rows)

def export_grid(source, output, *, bounds=BOUNDS, resolution=20.,
                reservoir=RESERVOIR, access_date, kind="measured"):
    if not str(source).startswith("/vsicurl/") and Path(source).resolve() == Path(output).resolve():
        raise ValueError("Output must not overwrite input")
    cols, rows = check_extent(bounds, resolution)
    date.fromisoformat(access_date)
    if kind not in ("measured", "synthetic"):
        raise ValueError("Explicit source data kind required")
    if len(reservoir) != 4 or not all(math.isfinite(x) for x in reservoir):
        raise ValueError("Explicit reservoir bounds required")
    west, south, east, north = bounds
    rw, rs, re, rn = reservoir
    if not (west <= rw < re <= east and south <= rs < rn <= north):
        raise ValueError("Reservoir must lie within crop")
    source_ds = gdal.Open(str(source), gdal.GA_ReadOnly)
    if source_ds.RasterCount != 1 or source_ds.GetRasterBand(1).GetNoDataValue() is None:
        raise ValueError("Expected one-band DEM with declared no-data")
    crs = source_ds.GetSpatialRef()
    expected = osr.SpatialReference()
    expected.ImportFromEPSG(6318)
    if not crs or not crs.IsSame(expected, ["IGNORE_DATA_AXIS_TO_SRS_AXIS_MAPPING=YES"]):
        raise ValueError("Source must be NAD83(2011) EPSG:6318; no implicit datum conversion")
    # The NOAA product's vertical datum is established by its metadata, not the
    # horizontal-only TIFF header. Caller must verify it is the nominated tile.
    with tempfile.TemporaryDirectory() as d:
        tmp = str(Path(d)/"subset.tif")
        opts = gdal.WarpOptions(options=[
            "-te", *[str(x) for x in bounds], "-te_srs", TARGET,
            "-t_srs", TARGET, "-novshift", "-tr", str(resolution), str(resolution),
            "-r", "average", "-ot", "Float32", "-dstnodata", str(NODATA), "-of", "GTiff"
        ])
        warped = gdal.Warp(tmp, source_ds, options=opts)
        if warped is None or (warped.RasterXSize, warped.RasterYSize) != (cols, rows):
            raise RuntimeError("Failed or unexpected cropped grid")
        z = warped.GetRasterBand(1).ReadAsArray().astype(np.float32)
        valid = np.isfinite(z) & (z != NODATA)
        xx = west + (np.arange(cols)+0.5)*resolution
        yy = north - (np.arange(rows)+0.5)*resolution
        selection = (xx[None,:] >= rw) & (xx[None,:] < re) & (yy[:,None] >= rs) & (yy[:,None] < rn)
        if not selection.any() or not np.all(valid[selection] & (z[selection] < 176.)):
            raise ValueError("Explicit reservoir must contain only valid, below-baseline cells")
        cells = np.where(valid, 1, 0).astype(np.uint8)
        cells[selection] = 2
        interface = ((cells[:, :-1] == 2) & (cells[:, 1:] == 1)).any() or ((cells[:, :-1] == 1) & (cells[:, 1:] == 2)).any() or ((cells[:-1,:] == 2) & (cells[1:,:] == 1)).any() or ((cells[:-1,:] == 1) & (cells[1:,:] == 2)).any()
        if not interface or not (cells == 1).any():
            raise ValueError("Explicit source must touch a simulated cell")
        digest = hashlib.sha256(np.where(valid,z,0).astype("<f4").tobytes() + valid.astype("u1").tobytes()).hexdigest()
        values = [float(v) if ok else None for v,ok in zip(z.ravel(),valid.ravel())]
        data = {
            "format":"hiveterra-grid-v2", "kind":kind,
            "name":"Illinois Beach — Lake Michigan" if kind=="measured" else "Synthetic coastal import test",
            "note":"Historical NOAA/USACE survey-derived raster, not current terrain or a validated flood forecast." if kind=="measured" else "Synthetic test fixture, NOT Earth data.",
            "units":"m", "verticalDatum":VERTICAL, "horizontalCRS":TARGET,
            "origin":[west,north], "cellSize":resolution, "cols":cols, "rows":rows,
            "waterbody":"Lake Michigan", "baselineLevel":176.,
            "baselineKind":"chart low-water datum (not observed water level)", "baselineSource":BASELINE,
            "provenance":{
                "product":"2012 USACE NCMP Topobathy Lidar DEM: Lake Michigan (IL, IN, MI, WI), InPort 64447" if kind=="measured" else "Synthetic test GeoTIFF",
                "attribution":f"OCM Partners, accessed {access_date}; USACE / JALBTCX, NOAA Office for Coastal Management; InPort 64447" if kind=="measured" else "Synthetic test, no measured data",
                "metadataURL":METADATA,"sourceURL":SOURCE,"sourceCRS":HORIZONTAL,
                "sourceVerticalDatum":VERTICAL,"sourceResolution":"1 m nominal" if kind=="measured" else "synthetic fixture",
                "surveyDate":"2012 collection (catalog)" if kind=="measured" else "synthetic",
                "accessDate":access_date,"transform":f"GDAL {gdal.VersionInfo('RELEASE_NAME')}; horizontal EPSG:6318 → EPSG:6345; average resampling; no vertical shift; bounds {list(bounds)}; {resolution:g} m square cells",
                "reservoirSelection":f"Explicit offshore rectangle in projected metres {list(reservoir)}; verified each selected bed below 176 m chart datum; not inferred solely from elevation.",
                "subsetSha256":digest,
            },
            "elevation":values, "cellType":cells.ravel().tolist(),
        }
        output = Path(output)
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(data, ensure_ascii=False, separators=(",",":"))+"\n",encoding="utf-8")
        warped = None
    print(f"{output}: {cols} x {rows}; valid={int(valid.sum())}, reservoir={int(selection.sum())}, no-data={int((~valid).sum())}; subset SHA-256 {digest}")
    return data

def main():
    p=argparse.ArgumentParser(description=__doc__)
    group=p.add_mutually_exclusive_group(required=True)
    group.add_argument("--input",type=Path,help="Local original NOAA IL_01 TIFF, not a prewarped or unrelated raster")
    group.add_argument("--remote",action="store_true",help="Explicitly read documented NOAA tile by HTTP byte ranges; no full-catalog fetch")
    p.add_argument("--confirm-datum",required=True,choices=[VERTICAL], help="Confirm NOAA product metadata: IGLD85 metres; not NAVD88 or local LWD depths")
    p.add_argument("--access-date",required=True)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--bounds",type=float,nargs=4,default=BOUNDS)
    p.add_argument("--reservoir",type=float,nargs=4,default=RESERVOIR)
    p.add_argument("--resolution",type=float,default=20.)
    args=p.parse_args()
    if args.input and (not args.input.is_file() or args.input.name != "2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif"):
        p.error("Local input must be the original nominated NOAA TIFF")
    if args.input and args.input.resolve() == args.output.resolve():
        p.error("Output must not overwrite input")
    if args.remote:
        gdal.SetConfigOption("GDAL_DISABLE_READDIR_ON_OPEN","EMPTY_DIR")
        gdal.SetConfigOption("CPL_VSIL_CURL_ALLOWED_EXTENSIONS",".tif")
        gdal.SetConfigOption("GDAL_HTTP_TIMEOUT","20")
        gdal.SetConfigOption("GDAL_HTTP_MAX_RETRY","0")
        gdal.SetConfigOption("GDAL_HTTP_MULTIRANGE","SERIAL")
    export_grid("/vsicurl/"+SOURCE if args.remote else args.input,args.output,
                bounds=tuple(args.bounds),resolution=args.resolution,reservoir=tuple(args.reservoir),access_date=args.access_date)

if __name__=="__main__":
    main()
