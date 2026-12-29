# Regional Coastal Terrain Tiles & Datum-Safe Ingestion (Mission 007)

## 1. Public Coverage Audit (Illinois & Wisconsin Lake Michigan Coast)

Before expanding beyond the initial 1.2 × 1.0 km Illinois Beach grid, public
federal coastal datasets were audited directly against official NOAA/USACE
and USGS product records:

| Source product | Survey date / version | Native resolution | Horizontal CRS | Vertical datum | License / attribution | Suitability for direct Lake Michigan IGLD85 tiling |
| --- | --- | --- | --- | --- | --- | --- |
| **NOAA / USACE 2012 NCMP Topobathy Lidar DEM: Lake Michigan** (InPort [64447](https://www.fisheries.noaa.gov/inport/item/64447)) | 2012 collection (`USACE_Lake_Mich_DEM_2012_9265`) | 1 m nominal bare-earth topobathy | `EPSG:6318` NAD83(2011) | `EPSG:5609` IGLD85 metres | Public domain; OCM Partners / USACE JALBTCX / NOAA OCM attribution | **Verified & used.** Direct seamless land + nearshore bathymetry in IGLD85. Contains 11 IL tiles (`IL_01`–`IL_11`, `42.496° N` south through Chicago) and 51 WI tiles (`WI_01`–`WI_48` + quads, `45.098° N` down to `44.118° N`). |
| **USGS 3DEP 1/3 arc-sec & 1 m DEM** | Rolling updates | ~10 m / 1 m land-only | NAD83 / UTM | **NAVD88** (orthometric) | Public domain (USGS) | **Blocked for direct merge.** Land-only (no underwater nearshore bathymetry) and NAVD88 vertical datum differs spatially from IGLD85; requires an audited location-specific NOAA VDatum conversion and explicit land/water source separation. |
| **NOAA NCEI Great Lakes Bathymetry** | Multi-era compiled | 3 arc-sec (~90 m) | WGS84 / NAD83 | Lake low-water datum depth (or MSL in Grid Extract) | Public domain (NOAA NCEI) | **Blocked for direct merge.** Uses depth-below-LWD or MSL sign/reference conventions rather than absolute IGLD85 topobathy heights, and lacks nearshore beach/bluff continuity. |

### Documented Southern Wisconsin Coverage Blocker

Inspection of the official NOAA `USACE_Lake_Mich_DEM_2012_9265/wi/` catalog
confirmed that the 2012 NCMP Wisconsin tiles begin northward at
**`44.1176° N`** (`2012_NCMP_WI_Michigan_48_BareEarth_1mGrid.tif`, Manitowoc /
Two Rivers). The southern Wisconsin shoreline (`42.496° N` to `44.118° N`,
covering Kenosha, Racine, and Milwaukee immediately north of Illinois Beach)
is **not present** in the 2012 NCMP `wi/` directory. Rather than silently
mixing NAVD88 USGS 3DEP land DEMs with NCEI depth soundings or fabricating
coverage, this blocker is explicitly recorded in
`HiveTerra/data/coastal-tiles/manifest.json` (`coverageBlockers`).

## 2. Verified Two-Tile Illinois Beach Corridor (`hiveterra-tileset-v1`)

Using the exact same verified NOAA/USACE `2012_NCMP_IL_Michigan_01_BareEarth_1mGrid.tif`
source (`lat 42.4066°–42.4961° N`), Mission 007 retains the known-good 20 m
Illinois Beach grid unchanged and adds a verified adjacent northern tile:

- **Manifest**: `HiveTerra/data/coastal-tiles/manifest.json` (`hiveterra-tileset-v1`)
- **Corridor bounds**: `[433400, 4697400, 434600, 4699400]` m in `EPSG:6345` (`NAD83(2011) / UTM 16N`), `1.2 × 2.0 km`
- **Vertical datum**: `EPSG:5609` (IGLD85 metres), chart low-water baseline `176.0 m` (not an observed water level)
- **Tile `il-beach-0-0` (Known-good South fixture, unchanged)**:
  - File: `HiveTerra/data/lake-michigan-illinois-beach.json`
  - Bounds: `[433400, 4697400, 434600, 4698400]` m · `60 × 50` @ `20 m`
  - Counts: `2,995` valid, `100` reservoir, `5` no-data
  - `subsetSha256`: `d9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335`
- **Tile `il-beach-0-1` (Second verified measured tile — Illinois Beach North / Zion Shore)**:
  - File: `HiveTerra/data/coastal-tiles/lake-michigan-illinois-beach-north.json`
  - Bounds: `[433400, 4698400, 434600, 4699400]` m · `60 × 50` @ `20 m`
  - Counts: `2,968` valid, `100` reservoir, `32` no-data (uninterpolated `null`), elevation `170.38–182.15 m` IGLD85
  - `subsetSha256`: `4048d543f061866bd6c63366c6f06f44d56f832094aaf7606ba0102f123e1888`
- **Shared Seam Verification (`N = 4698400.0 m`)**:
  - `60` valid adjacent pairs (`0` no-data seam pairs), `2` continuous offshore reservoir pairs (`0` class mismatches)
  - RMS elevation step across the 20 m boundary: **`0.2174 m`**; max coastal bluff step: **`1.2301 m`**

### Render LOD vs Simulation Grid Separation

- **LOD 0 (`20 m`, `60 × 50`)**: Authoritative simulation grid validated by
  `HiveTerraTerrain.parse()` and fed to `HiveTerraSolver`.
- **LOD 1 (`40 m`, `30 × 25`)**: Render-preview-only files
  (`il-beach-0-0-lod1-40m.json`, `il-beach-0-1-lod1-40m.json`, format
  `hiveterra-render-lod-v1`). Coarse cells preserve `null` when all 4 children
  are no-data and are explicitly flagged `simulationAllowed: false` so coarse
  preview grids can never be fed into the conservative water solver.

## 3. Bounded Tile Loader, Cache & Cancellation (`HiveTerra/tiles.js`)

`HiveTerraTiles` (`HiveTerra/tiles.js`) validates `hiveterra-tileset-v1`
manifests, runs north-south/east-west seam checks (`checkTileSeam`), enforces
safe relative paths and SHA-256 checksums, and provides `createTileLoader()`
with:

- Bounded memory (`maxCacheBytes`, `maxCachedTiles`) and automatic LRU eviction;
- Request cancellation (`AbortController` + monotonic tokens via `cancel()` and `cancelAll()`);
- Explicit invalid-source rejection (HTTP errors, byte-length mismatches, checksum failures, CRS/datum mismatches, or fabricated no-data values);
- Strict separation between `loadSimulationTile()` (LOD 0 only) and `loadRenderTile()` (LOD 0 or LOD 1 preview).

## 4. Reproduce Locally

The pure-stdlib importer requires **no GDAL, NumPy, paid services, or credentials**
and never fetches remotely unless `--remote` is explicitly specified (5.7 MB
bounded HTTP range read for the North tile):

```sh
/usr/bin/python3 scripts/import_coastal_north_tile.py \
  --remote --confirm-datum EPSG:5609 --access-date 2026-12-29 \
  --output-dir /tmp/reproduced-coastal-tiles
```

Run tests:

```sh
/usr/bin/python3 -m unittest discover -s tests -v
node --test tests/*.test.cjs
```

**Scientific caveat**: Expanding measured terrain coverage improves spatial
context only; a larger visual domain does not make the simplified four-neighbour
redistribution model a validated hydrodynamic or flood-forecast model.
