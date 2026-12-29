# Lake Michigan regional dataset (Mission 003)

## Actual data in this release

`HiveTerra/data/lake-michigan-illinois-beach.json` is a derived raster of
historical NOAA/USACE survey data, **not synthetic terrain**. It covers a
1,200 × 1,000 m coastal rectangle on the Illinois Beach shoreline. The
60 × 50 grid is at 20 m resolution. Of 3,000 cells, 2,995 contain source-derived
elevations; 100 of those are the explicitly selected offshore source reservoir,
2,895 are simulated cells, and five are no-data. The valid elevations range
from about 170.28 to 181.55 m IGLD85.

Source: OCM Partners, accessed 2026-12-29, **2012 USACE NCMP Topobathy Lidar
DEM: Lake Michigan (IL, IN, MI, WI)**, NOAA InPort 64447.
Credit: USACE / JALBTCX and NOAA Office for Coastal Management.
[Product record](https://www.fisheries.noaa.gov/inport/item/64447) ·
[Detailed raster metadata](https://coast.noaa.gov/htdata/raster5/elevation/USACE_Lake_Mich_DEM_2012_9265/usace2012_lake_mi_dem_m9265_met_forHumans.html) ·
[Source TIFF](https://coast.noaa.gov/htdata/raster5/elevation/USACE_Lake_Mich_DEM_2012_9265/il/2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif).

The metadata identifies geographic NAD83(2011) and IGLD85 heights, nominal
1 m source spacing. The original TIFF's horizontal CRS, raster size
(5604 × 9948) and no-data sentinel were inspected. Its vertical reference is
documented by the product metadata, not inferred from the horizontal header.
NOAA describes a narrow historical coastal survey; this is not a survey of the
whole lake or a guarantee of present-day conditions. Valid cell averages
include terrain below chart datum, not a promise that each value is an
individual bathymetric sounding.

### Processing specification

- Source EPSG:6318, vertical EPSG:5609 (IGLD85 metres).
- Destination NAD83(2011) / UTM zone 16N (EPSG:6345), north-up, square
  20 m cells, pixel-centre values, row-major from the northwest.
- Bounds in projected metres: west 433400, south 4697400, east 434600,
  north 4698400. Explicit source strip: eastmost 40 m
  (434560–434600 easting, same northing span).
- GDAL 3.10.3 average resampling, using valid contributing samples; no
  extrapolative gap-fill or manual terrain changes. Fully missing cells are
  null, even if surrounded by water. Partially covered cells can have
  averages of their valid contributors. No vertical datum conversion.
- Source reservoir strip chosen on the known offshore side of this
  Illinois shoreline; every selected bed is verified below chart datum and
  adjacent to a simulated cell through the reservoir. This boundary is a
  deliberate illustrative model assumption, not a measured shoreline mask.
- Digest of the cropped array (little-endian float32 row-major, zero for
  no-data, then uint8 validity bytes):
  `d9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335`.
  Two separate bounded remote crops produced the same digest.
  We did not retrieve or hash the entire source TIFF.

NOAA's [Great Lakes chart datums](https://www.tidesandcurrents.noaa.gov/gldatums.html)
give Lake Michigan a low-water chart datum of 176.0 m IGLD85.
It is a **reference, not a contemporary observed lake surface**.
The initial scenario fills only below-reference simulated terrain connected
to the explicit wet reservoir (four-neighbour connectivity). Isolated
depressions and no-data stay dry. Higher/lower targets are hypothetical,
and reset returns to the chart baseline. The source is an open prescribed
reservoir, outside the simulation volume; other local boundaries are
closed. The reservoir exchange cap and simplified solver are illustrative,
not calibrated inflow, flood arrival times or hydrodynamic predictions.

## Reproduce locally

Debian/Ubuntu: install `gdal-bin python3-gdal python3-numpy` from your
distribution. Use system Python that has the GDAL bindings. This command
is explicit opt-in for HTTP byte-range access to a single named NOAA
GeoTIFF; it requests a small window, not the whole data catalog:

```sh
/usr/bin/python3 scripts/import_lake_michigan.py \
  --remote --confirm-datum EPSG:5609 --access-date 2026-12-29 \
  --output /tmp/reproduced-lake-michigan.json
```

For an offline original TIFF, replace `--remote` with
`--input /path/to/2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif`.
Confirm the official product metadata, units, CRS and vertical reference
before using the input; the local file name and horizontal CRS are checked
but no complete authoritative source checksum was supplied. The importer
rejects other CRSs, mismatched bounds, excessive grids, dry/no-data
reservoir strips and overwrite of the input. A different GDAL version
may produce slightly different resampling values. The output records the
version, coordinates and digest; do not silently replace the shipped
dataset when reproducing.

## Why not stitch arbitrary DEM sources together yet?

- [USGS 3DEP products](https://www.usgs.gov/faqs/what-types-elevation-datasets-are-available-what-formats-do-they-come-and-where-can-i-download)
  include 1/3 arc-second (~10 m) and local 1 m DEMs; the
  [datum documentation](https://www.usgs.gov/faqs/what-projection-horizontal-datum-vertical-datum-and-resolution-a-usgs-digital-elevation-model)
  describes generally NAD83 horizontal and NAVD88 vertical. Verify the
  individual source; no constant IGLD85 offset is assumed.
- [NOAA NCEI Great Lakes bathymetry](https://www.ncei.noaa.gov/products/great-lakes-bathymetry)
  uses lake-specific low-water reference for lake products; its Grid Extract
  product uses a mean-sea-level reference. Distinguish product and elevation
  sign conventions before combining them. A lake depth below LWD is not
  an absolute IGLD85 height until correctly transformed.
- [NOAA VDatum](https://vdatum.noaa.gov/docs/datums.html) documents the
  reference systems. For any NAVD88 or lake-datum source, require a verified
  location-appropriate transformation and audit it before mosaicking.
- [GEBCO 2025](https://www.gebco.net/data-products-gridded-bathymetry-data/gebco2025-grid)
  provides a 15-arc-second global grid with an assumed mean-sea-level
  reference and source heterogeneity. It is a separate, coarse navigation
  layer for Mission 004; do not mix it into this local IGLD85 terrain.
  Attribution: GEBCO Compilation Group (2025), GEBCO 2025 Grid,
  DOI 10.5285/37c52e96-24ea-67ce-e063-7086abc05f29.

## Format v2 (specialized local region)

The top-level metadata identifies the product, access date, original
resolution/CRS, datum, transform, SHA-256, source URL and attribution.
The baseline is 176 m IGLD85 with an official source link. `cellType`
is an array of equal length to `elevation`: 0 means no-data and requires a
JSON null elevation; 1 means simulated terrain; 2 means prescribed reservoir
with a valid bed below baseline. Only 1 and 2 have finite elevations. v2
does not accept the old v1 mask; v1 remains supported for synthetic terrain.
Projected origin is the northwest outer corner, not a pixel centre.
The first v2 importer deliberately supports one product, datum,
projection and lake instead of silently handling other reference systems.
User-imported metadata is declarative, not cryptographic proof of origin.

No use for emergency decisions, navigation, construction, or engineering
flood risk. The code is MIT; the survey-derived data retains its source
attribution and NOAA/USACE use caveats.
