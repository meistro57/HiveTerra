# Tiled regional terrain ingestion (Mission 007)

Mission 007 expands the measured Lake Michigan coastal terrain with a
reproducible, datum-safe **tiled regional manifest** and a stdlib-only
importer. It does not edit the 3D renderer or the solver, and the existing
`HiveTerra/data/lake-michigan-illinois-beach.json` 20 m grid remains the
known-good fixture (`r0c0`). The extension is an illustrative measured-terrain
ingestion product, **not** a validated hydrodynamic model, flood forecast,
navigation or engineering dataset.

## Source review and coverage decision

### Pinned source

The extension uses two tiles from the same pinned product as the existing
fixture:

- **2012 USACE NCMP Topobathy Lidar DEM: Lake Michigan (IL, IN, MI, WI)**,
  NOAA InPort [64447](https://www.fisheries.noaa.gov/inport/item/64447), NOAA
  Digital Coast directory
  [`USACE_Lake_Mich_DEM_2012_9265`](https://coast.noaa.gov/htdata/raster5/elevation/USACE_Lake_Mich_DEM_2012_9265/).
- Credit: USACE / JALBTCX and NOAA Office for Coastal Management; cite
  `OCM Partners, accessed 2026-12-29, 2012 USACE NCMP Topobathy Lidar DEM:
  Lake Michigan (IL, IN, MI, WI), InPort 64447`. U.S. Government work,
  access constraints None; NOAA provides no warranty and notes the data only
  represent the survey time.
- Native format: 95 one-metre bare-earth GeoTIFF tiles (IL 11, IN 7, MI 26,
  WI 51), horizontal **NAD83(2011) geographic EPSG:6318**, vertical
  **IGLD85 metres EPSG:5609**, tiled 512 × 512 Deflate/Predictor-3 float32.
- Survey dates from the product metadata: 2012-09-02 to 2012-10-19 and
  2013-11-05 to 2013-11-26. The existing fixture and this extension use the
  catalog designation `2012 collection (catalog)` consistently; acquisition
  dates are recorded here rather than inferred per cell.
- Pinned tiles used:
  - `il/2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif` (the existing
    fixture's source, footprint ~42.4066–42.4961° N)
  - `il/2012_NCMP_IL_Michigan_02_BareEarth_1mGrid.tif` (adjacent south,
    footprint ~42.3091–42.4145° N)

The two GeoTIFF origins share the same 1 m grid alignment (origin offsets
are integer pixels). Their **valid data masks meet near the northing seam**
with a narrow no-data gap (about 9 m at sampled columns) and **no over-
lapping valid source pixels** in the generated region (the importer compares any valid overlap; the manifest
records `pixelsCompared: 0`). The 20 m cells average only valid 1 m
contributors, so no elevation is fabricated and no-data stays null.

### Reviewed but not mixed

- **2020 USACE NCMP Topobathy Lidar DEM: Lake Michigan (IL, IN, MI, WI)**,
  NOAA InPort [71376](https://www.fisheries.noaa.gov/inport/item/71376) — 1 m,
  EPSG:6345 / EPSG:5609, IL/WI coverage with 2020 acquisition; not mixed into
  this 2012 manifest because it is a different survey epoch.
- **USGS 3DEP 1 m and 1/3 arc-second DEMs** — 1 m project tiles and ~10 m
  seamless tiles exist along both Illinois and Wisconsin shores, but are
  NAD83 / **NAVD88 metres**, not IGLD85. No constant offset is assumed and no
  vertical conversion is silently applied.
- **NOAA NCEI Bathymetry of Lake Michigan (1996)**, DOI
  [10.7289/V5B85627](https://doi.org/10.7289/V5B85627) — ~3 arc-second
  (~90 m), NAD83 geographic, Lake Michigan Low Water Datum (Grid Extract uses
  mean sea level). Coarser offshore bathymetry with different datum semantics
  is not equated with 20 m topobathy or mixed into this grid.
- **Coverage blocker for the next northern coastal strip on this product:**
  the 2012 product's Wisconsin tiles start near 44.1176° N while IL_01 ends
  near 42.4961° N; there is no contiguous northern tile in the pinned 2012
  dataset. The gap is recorded in the manifest `coverage.northwardBlocker` and
  in the UI rather than filled, interpolated or silently substituted from a
  different survey or datum. This extension therefore uses the adjacent
  verified IL_02 tile south of the existing fixture. The full 5.5 GB product
  is not downloaded; only selected 512 × 512 blocks are fetched by explicit
  HTTP Range requests.

## Regional manifest and tiles

`HiveTerra/data/lake-michigan-region.json` is a `hiveterra-region-v1`
manifest. It pins shared metadata once for all tiles:

- Region origin/bounds: EPSG:6345 (UTM 16N) metres,
  `[433400, 4694400, 434600, 4698400]`, 60 × 200 cells at 20 m
  (1.2 km × 4.0 km), northwest origin `[433400, 4698400]`.
- `tileSize` 60 × 50 cells, `tileGrid` 1 × 4 = four tiles (`r0c0`…`r3c0`),
  each with bounds, row/column, byte length, file SHA-256 and raster subset
  SHA-256.
- Horizontal EPSG:6345 / vertical EPSG:5609, Lake Michigan baseline 176 m
  IGLD85 chart low-water datum (not an observed level), baseline source link.
- Explicit semantics: cellType 0 = no-data blocked (elevation must be `null`),
  1 = simulated terrain (finite elevation), 2 = prescribed reservoir (finite
  bed strictly below 176 m). The reservoir strip is the existing explicit
  offshore eastmost 40 m (`x` in [434560, 434600) m); no-data cells in the
  strip remain no-data and are never fabricated.
- Provenance: product, attribution, metadata URL, license/use notes, survey
  dates, native resolution, source CRS/datum, target CRS/datum, access date,
  transform description, importer path, source tile URLs/bounds and source
  overlap check.
- `levelsOfDetail`: authoritative `sim-20m` (factor 1, role `simulation`,
  `simulationUsable: true`) plus `render-40m` and `render-80m` descriptors
  (`role: "render-only"`, `simulationUsable: false`). Render LODs are metadata
  previews derived from the simulation grid, never solver input; the loader
  rejects non-simulation LODs with `LOD_NOT_SIMULATION`.
- `coverage`: status, source coverage note, northward blocker and the three
  reviewed alternatives above.

Tile files:

| Tile | File | Source tiles | Notes |
|---|---|---|---|
| `r0c0` | `HiveTerra/data/lake-michigan-illinois-beach.json` | IL_01 | Existing known-good 20 m fixture, untouched; 5 no-data, 100 reservoir cells |
| `r1c0` | `HiveTerra/data/regions/lake-michigan-2012/r1c0.json` | IL_01 | New measured tile; 8 no-data, 100 reservoir cells |
| `r2c0` | `.../r2c0.json` | IL_01, IL_02 | New measured tile crossing the adjacent source mask meeting |
| `r3c0` | `.../r3c0.json` | IL_01, IL_02 | New measured tile extending south |

All tiles are immutable `hiveterra-grid-v2` JSON with no-data as `null` and
explicit reservoir beds below 176 m. The existing fixture's subset digest is
preserved exactly as `d9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335`.

## Reproducible importer

`scripts/import_coastal_tiles.py` is **stdlib-only** (no GDAL, NumPy or
third-party packages). It reads only required classic-TIFF blocks from the
pinned GeoTIFFs using explicit HTTP Range reads (or local originals), decodes
Deflate/Predictor-3 tiles with the same byte-plane accumulation/interlace
order as libtiff, converts source pixel centres from EPSG:6318 to EPSG:6345
horizontally, computes the 20 m destination cell by averaging valid 1 m
source pixel centres inside that cell, rounds means to 4 decimal metres for
deterministic JSON, and never vertically shifts, interpolates or fills gaps.
Source priority is explicit and deterministic; overlaps are compared and
rejected above 1.0 m (none were present in this region). Output is fixed
order, fixed precision, fixed access date argument and deterministic digests.

Re-run only when intentionally updating a source; this reads ~18 MB in ~66
bounded Range requests for the current region and does not bulk download the
5.5 GB product:

```sh
python3 scripts/import_coastal_tiles.py --remote \
  --confirm-datum EPSG:5609 --access-date 2026-12-29 \
  --output HiveTerra/data/regions/lake-michigan-2012 \
  --manifest HiveTerra/data/lake-michigan-region.json \
  --existing-tile HiveTerra/data/lake-michigan-illinois-beach.json
```

The importer rejects regions outside the documented Illinois Beach tile
area, non-exact square cells, non-tile-multiple regions, wrong source CRS,
unexpected no-data/predictor settings, overlapping-source disagreements over
tolerance, reservoir beds not below baseline, and output paths that would
overwrite the known-good fixture. A large visual domain alone is not evidence
of a validated hydrodynamic model.

## Tile loader, cache and checks

`HiveTerra/terrain-tiles.js` is a dependency-free UMD module
(`HiveTerraTerrainTiles`) with:

- `validateManifest()` — validates format, CRS/datum/units/baseline, bounds,
  grid/tile dimensions, semantics, unique tile positions and bounds, safe
  relative paths, checksum shape, LOD roles and provenance/source linkage.
- `validateTileData()` — checks tile format/metadata/origin/geometry match
  manifest, provenance consistency, no-data cells have `null` elevation
  (rejecting fabricated values with `NODATA_FABRICATION`), valid cells are
  finite, and reservoir beds are strictly below baseline.
- `compareOverlap()` — compares aligned overlapping tiles and rejects
  cell-type or elevation disagreements (`OVERLAP_MISMATCH`).
- `checkSeams()` — requires complete tile coverage, validates loaded tiles,
  computes adjacent-cell steps across horizontal/vertical seams and rejects
  steps above a configurable limit (`SEAM_MISMATCH`; default 5 m; current
  max is about 1.81 m). Missing tiles reject with `COVERAGE_INCOMPLETE`.
- `createLoader()` — async loader with pending-request deduplication,
  manifest-relative URL resolution, byte-length and WebCrypto SHA-256
  verification when available, structural validation regardless, an LRU
  cache bounded by entries and bytes, per-load cancellation via
  `AbortSignal` (`ABORTED`), explicit error codes (`CHECKSUM_MISMATCH`,
  `BYTE_LENGTH_MISMATCH`, `INVALID_SOURCE`, `INVALID_TILE`,
  `LOD_NOT_SIMULATION`, `UNKNOWN_TILE`, `FETCH_FAILED`, `DISPOSED`),
  `clearCache()`, `getStats()` and `dispose()`. It never changes the
  simulation grid or renderer state.

`HiveTerra/regions.html` (with `regions.js`/`regions.css`) displays the
manifest provenance, coverage blocker and reviewed alternatives, LOD table,
per-tile checksum/seam status and tile cell/no-data/reservoir counts after
loading and verifying the tiles. It is linked from the regional nav and docs.

## Verification

```sh
/usr/bin/python3 -m unittest discover -s tests -v
node --test tests/*.test.cjs
```

`tests/terrain-tiles.test.cjs` covers manifest validation/rejections, file
checksums, bounded LRU cache/cancellation, checksum/byte-length/JSON/
no-data/reservoir errors, LOD separation, seam/overlap checks and real tile
loads. `tests/test_import_coastal_tiles.py` (stdlib-only, runs without GDAL)
covers predictor-3 row decoding, bounds guard, existing fixture digest,
committed manifest/tile checksums and semantics, contiguous seam steps and
deterministic exporter output from a synthetic source. The optional
Playwright browser smokes were not run in this environment; the new
`regions.html` view has static asset-contract checks but still needs a real
browser/device pass.

## Limits

- This is a small **measured terrain ingestion** extension, not a lake-wide
  terrain mosaic, live water observation, hydrodynamic simulation or flood
  forecast. Datum and provenance differences with USGS 3DEP and NCEI
  bathymetry remain explicit and unconverted/unmixed.
- Source tiles are historical 2012 surveys; temporal change, sensor error,
  no-data patches and resampling uncertainty remain. The 4-decimal metre
  rounding is deterministic storage, not survey accuracy.
- No renderer, solver conservation logic, source terrain array or existing
  fixture was modified. The larger domain alone is not validation of any
  numerical model.
