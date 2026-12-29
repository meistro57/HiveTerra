#!/usr/bin/env python3
"""Create the bounded, point-sampled GEBCO 2025 navigation globe.
No global 7 GB download. Input is the exact 360 x 720 OPeNDAP ASCII subset.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import re
import struct
import urllib.request

SOURCE = "https://dap.ceda.ac.uk/thredds/dodsC/bodc/gebco/global/gebco_2025/ice_surface_elevation/netcdf/GEBCO_2025.nc"
QUERY = SOURCE + ".ascii?elevation%5B60:120:43140%5D%5B60:120:86340%5D"
DOI = "10.5285/37c52e96-24ea-67ce-e063-7086abc05f29"
MAX_RESPONSE = 4_500_000
ROWS, COLS = 360, 720
STEP = 0.5
LAT0, LON0 = -90 + 60.5/240, -180 + 60.5/240

def parse(text):
    lines=text.strip().splitlines()
    if not any("Int16 elevation[lat = 360][lon = 720]" in line for line in lines[:10]):
        raise ValueError("Unexpected DAP dataset shape/type")
    start=lines.index("elevation.elevation[360][720]")+1
    vals=[]
    for row,line in enumerate(lines[start:start+ROWS]):
        fields=line.split(",")
        if fields[0].strip()!=f"[{row}]" or len(fields)!=COLS+1:
            raise ValueError("Unexpected row index or width")
        numbers=[int(v.strip()) for v in fields[1:]]
        if any(v < -12000 or v > 10000 for v in numbers):
            raise ValueError("Out-of-range height or missing-value sentinel")
        vals.extend(numbers)
    if len(vals)!=ROWS*COLS:
        raise ValueError("Incomplete elevation array")
    for axis,count,begin in (("lat",ROWS,LAT0),("lon",COLS,LON0)):
        idx=lines.index(f"elevation.{axis}[{count}]")+1
        values=[float(x) for x in lines[idx].split(",")]
        if len(values)!=count or any(not math.isfinite(v) or abs(v-(begin+i*STEP))>1e-8 for i,v in enumerate(values)):
            raise ValueError(f"Unexpected {axis} coordinates or direction")
    return vals

def export(text, output):
    vals=parse(text)
    output=Path(output)
    output.mkdir(parents=True,exist_ok=True)
    raw=struct.pack("<"+"h"*len(vals),*vals)
    chunk_rows=90
    files=[]
    for i in range(4):
        name=f"gebco-2025-halfdegree-{i}.i16"
        chunk=raw[i*chunk_rows*COLS*2:(i+1)*chunk_rows*COLS*2]
        (output/name).write_bytes(chunk)
        files.append({"file":name,"rows":chunk_rows,"startRow":i*chunk_rows,"bytes":len(chunk),"sha256":hashlib.sha256(chunk).hexdigest()})
    metadata={
      "format":"hiveterra-globe-v1","product":"GEBCO_2025 Grid, ice-surface elevation",
      "citation":"GEBCO Compilation Group (2025), GEBCO 2025 Grid",
      "doi":DOI,"sourceURL":SOURCE,"queryURL":QUERY,
      "metadataURL":"https://www.gebco.net/data-products-gridded-bathymetry-data/gebco2025-grid",
      "units":"m","horizontalCRS":"WGS84","verticalReference":"Assumed mean sea level; source heterogeneity",
      "sampling":"Point samples, every 120th 15-arc-second source cell; not area averages. South to north, west to east.",
      "cols":COLS,"rows":ROWS,"lat0":LAT0,"lon0":LON0,"stepDegrees":STEP,
      "byteOrder":"little-endian signed int16","min":min(vals),"max":max(vals),
      "sha256":hashlib.sha256(raw).hexdigest(),"chunks":files
    }
    (output/"manifest.json").write_text(json.dumps(metadata,indent=2)+"\n",encoding="utf-8")
    print(f"{len(vals)} samples, {len(raw)} bytes, range {min(vals)}..{max(vals)} m, SHA-256 {metadata['sha256']}")
    return metadata

def main():
    p=argparse.ArgumentParser(description=__doc__)
    source=p.add_mutually_exclusive_group(required=True)
    source.add_argument("--remote",action="store_true",help="Explicit bounded OPeNDAP request")
    source.add_argument("--input",type=Path,help="Previously fetched exact ASCII subset")
    p.add_argument("--output",type=Path,required=True)
    args=p.parse_args()
    if args.remote:
        with urllib.request.urlopen(QUERY,timeout=120) as response:
            data=response.read(MAX_RESPONSE+1)
    else:
        if args.input.stat().st_size>MAX_RESPONSE:
            p.error("ASCII input too large")
        data=args.input.read_bytes()
    if len(data)>MAX_RESPONSE:
        p.error("Response exceeded size cap")
    export(data.decode("ascii"),args.output)

if __name__=="__main__":
    main()
