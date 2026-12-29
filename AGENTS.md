# AGENTS.md

HiveTerra is a dependency-free, static browser simulation: a regional water-level
visualizer (`HiveTerra/index.html`) and a spherical Earth atlas
(`HiveTerra/globe.html`). There is **no build step, package manager, bundler,
framework, or lint config**. Everything is plain HTML/CSS/JS loaded via
`<script>` tags, plus stdlib/GDAL Python importers.

## Commands

Run all tests from the repository root:

```sh
node --test tests/*.test.cjs
/usr/bin/python3 -m unittest discover -s tests -v
```

- Use `/usr/bin/python3` (system Python) for the unittest suite if GDAL is
  installed via the distro; `tests/test_import_lake.py` skips itself when
  `osgeo`/`numpy` are unavailable.
- `tests/test_globe_import.py` and the rest are stdlib-only and always run.
- Optional real-browser smoke tests (require `playwright` + Chromium, or set
  `CHROMIUM_BIN`) and the bundled Three.js landscape suite:

```sh
python3 tests/browser_smoke.py
python3 tests/globe_browser_smoke.py
node tests/landscape_browser_audit.mjs
node tests/living_shoreline_browser_audit.mjs
(cd experiments/landscape && npm test)
```

- The landscape bundle is built from `experiments/landscape/` with pinned
  Three.js `0.188.0` and esbuild (`npm ci && npm run build`); keep the checked-in
  `HiveTerra/landscape/landscape.bundle.js` updated when editing
  `experiments/landscape/src/`.

Run the apps with a local static server (never `file://`; the pages `fetch()`
their JSON):

```sh
cd HiveTerra && python3 -m http.server 8000
# http://localhost:8000/  and  http://localhost:8000/globe.html
```

Serving the repo root and opening `/HiveTerra/` also works because all asset
links are relative.

Re-generate pinned data (only when intentionally updating a source; see the
docs first):

```sh
python3 scripts/import_gebco_globe.py --remote --output /tmp/hiveterra-globe
/usr/bin/python3 scripts/import_lake_michigan.py --remote --confirm-datum EPSG:5609 \
  --access-date 2026-12-29 --output /tmp/reproduced-lake-michigan.json
mkdir -p /tmp/hiveterra-region && cp HiveTerra/data/lake-michigan-illinois-beach.json /tmp/hiveterra-region/
python3 scripts/import_coastal_tiles.py --remote --confirm-datum EPSG:5609 \
  --access-date 2026-12-29 --output /tmp/hiveterra-region/tiles \
  --manifest /tmp/hiveterra-region/manifest.json \
  --existing-tile /tmp/hiveterra-region/lake-michigan-illinois-beach.json
```

## Layout

- `HiveTerra/solver.js` — UMD module exposing `HiveTerraSolver` (also
  `require`-able in Node): `validate()` and `createSimulation()`. The core
  four-neighbour conservative water-exchange solver.
- `HiveTerra/terrain.js` — UMD module `HiveTerraTerrain.parse(raw, label, solver)`.
  Validates `hiveterra-grid-v1` and `hiveterra-grid-v2` JSON and returns
  normalized grid data plus provenance/summary fields.
- `HiveTerra/water-render.js` — UMD `HiveTerraWaterRender`: Mission 005
  illustrative cinematic water shading (depth colour, directional ripples,
  shoreline foam, analytic reflections) with CPU, WebGL2 and async WebGPU
  backends, quality profiles, fallback selection and resource disposal.
- `HiveTerra/app.js` — regional page DOM glue: preset/file loading, canvas
  rendering (renderer + overlays; legacy Canvas2D fallback), controls, run loop.
- `HiveTerra/terrain-tiles.js` — UMD `HiveTerraTerrainTiles`: Mission 007
  manifest validation, render-LOD guard, overlap/seam checks and bounded
  cancellable tile loader/LRU cache with checksum verification and explicit
  error codes. Never edits solver or renderer state.
- `HiveTerra/regions.html`, `regions.js`, `regions.css` — tiled regional
  manifest provenance/coverage/checksum/seam view (links from index nav).
- `experiments/landscape/src/living.mjs`, `HiveTerra/landscape/` — Mission 020
  opt-in Living water mode: strictly validated `hiveterra-hydro-snapshot-v1`
  adapter, stale snapshot gate, deterministic fixed 1 s quantum stepper, actual
  snapshot surface/wet-mask/velocity rendering, computed arrows and illustrative
  flow shader effects across WebGL2 and Canvas2D fallback. Physics/ledger must
  remain identical across quality, playback and snapshot cadence; no hidden
  resets, no production solver/data changes; historical survey educational
  demonstration only. Flow effects are illustrative, not breaking-wave physics.
- `HiveTerra/hydro-terrain.js`, `HiveTerra/measured-hydro-lab/` — Mission 019
  verified 20 m survey adapter (file/subset checksums, IGLD85 local reference
  mapping, active/no-data/reservoir semantics, connected initial water,
  conservative reservoir boundary ledger, snapshot contract) and isolated
  measured-terrain lab. Research demonstration only; do not replace the
  production solver or treat hypothetical levels as forecasts.
- `HiveTerra/hydro-core.js`, `HiveTerra/hydro-lab/` — Mission 018 isolated
  experimental 2D shallow-water finite-volume core and standalone synthetic
  tank diagnostic page (CPU-first, not integrated into production; synthetic
  educational only, not a flood/tsunami/impact-wave forecast).
- `HiveTerra/globe-core.js` — UMD `HiveTerraGlobe`: pure sphere math, picking,
  manifest validation, Int16 decoding, false-color texture, `REGION` constant.
- `HiveTerra/globe-render.js` — UMD `HiveTerraGlobeRender`: WebGL shader
  renderer and CPU Canvas2D pixel fallback.
- `HiveTerra/globe.js` — globe page controller, pointer/keyboard input,
  data loading/checksum verification, renderer fallback.
- `HiveTerra/index.html`, `globe.html`, `regions.html`, `app.css`, `globe.css`,
  `regions.css` — markup/styles; element `id`s are a contract with the Node
  DOM-stub tests.
- `HiveTerra/data/` — bundled immutable data: measured v2 Lake Michigan grid
  (known-good fixture / region tile `r0c0`), synthetic v1 saddle, Mission 007
  regional manifest `lake-michigan-region.json` and new measured tiles under
  `regions/lake-michigan-2012/`, `globe/` manifest + four `.i16` chunks.
- `scripts/import_coastal_tiles.py` — stdlib-only bounded NOAA 2012 NCMP tiled
  importer (explicit Range reads or local originals; no GDAL needed).
- `docs/` — provenance, datum, processing, rendering architecture, regional
  tiled manifest/coverage blocker (`docs/regional-tiles.md`) and reproduction
  details. Read these before touching data or solver assumptions.
- `tests/` — Node `node:test` files (`*.test.cjs`), Python `unittest` files and
  optional Playwright browser smokes (`*_smoke.py`, `water_render_browser.py`).

## Architecture and data flow

Regional path: `app.js` fetches a preset JSON → `terrain.parse()` validates
format/provenance and runs `solver.validate()` → `createSimulation(terrainInput,
options)` → `sim.reset()` → rAF loop calls `sim.step(dt, riseRate)` and redraws
from `sim.depth`/`sim.speed`/`sim.water`. Globe path: `globe.js` loads
`data/globe/manifest.json`, fetches four chunks, checks byte lengths and
(where `crypto.subtle` exists) SHA-256, `core.decode()` → `core.texture()` →
`render.webglRenderer()` with automatic fallback to `canvasRenderer()` on
failure/context loss. The globe links to the regional app via
`index.html?terrain=lake` (the regional app currently always boots the `lake`
preset regardless, but keep the link).

### Solver model (non-obvious)

- Cell classes: v1 `mask` uses `0` = prescribed source/outside, `1` = simulated
  terrain. v2 `cellType` uses `0` = no-data (elevation must be `null`,
  impermeable), `1` = simulated terrain, `2` = prescribed reservoir (bed must
  be below baseline, outside simulated volume, acts as a sill). v2 rejects
  `mask` and requires at least one wet reservoir cell touching a simulated cell.
- Explicit-cell grids (`v2`) **require `mode: 'lake'`**; passing `'ocean'`
  throws. Legacy v1 can run `'ocean'` or `'lake'`.
- Water ledger invariant, tested to `1e-6` plus `1e-12 * accounted`:
  `massBalance() = totalVolume() - (initialVolume + sourceAdded - sourceRemoved - boundaryOut)`.

  `initialVolume` is set once by `reset()`; `boundaryOut` stays 0. Do not
  reintroduce overflow clipping; transfers are limited to donor volume,
  receiver capacity, and pairwise equalization.
- `reset()` on explicit v2 grids flood-fills only below-baseline cells connected
  (4-neighbour) to a wet reservoir; isolated depressions stay dry. UI Reset
  resets the lake level to `grid.baseline` (chart datum) while preserving the
  selected target level.
- `step(dtRequested, riseRate)`: `riseRate` is m per simulated hour applied over
  actual integrated time (respects `maxDt`/`maxSubsteps`), never wall-clock
  time. Default `buildup` cap is 0.05 m³/s per exposed cell; `0` = unlimited.
- Solver copies terrain arrays defensively. Never mutate terrain objects; tests
  assert input JSON is unchanged.
- Speed is an illustrative exchange-speed proxy, not a physical velocity. Do
  not describe the model as flood forecasting, hydrodynamic, or validated.

### Data and datum rules

- v2 regional format is intentionally hard-locked to one product: Lake Michigan,
  `horizontalCRS: EPSG:6345`, `verticalDatum: EPSG:5609` (IGLD85), `baselineLevel:
  176` (chart low-water datum, **not** an observed water level), full HTTPS
  provenance and 64-hex `subsetSha256`. `terrain.parse()` rejects anything else.
  Changing CRS/datum/waterbody requires a deliberate format and docs change.
- Globe data is GEBCO 2025 0.5° point samples (720×360 = 259,200 Int16 values),
  WGS84, assumed mean sea level. Do **not** mix globe elevations with the
  local IGLD85 grid. Sampling offsets `LAT0`/`LON0` are documented and tested.
- Data and docs are pinned for reproducibility: `docs/globe-data.md` and
  `docs/lake-michigan-data.md` record exact queries, hashes, sample extrema and
  dimensions. Tests assert exact hashes, counts (`min -10764`, `max 6329`,
  `missingCount 5`, `reservoirCount 100`, `subsetSha256 d949…`) and known
  samples. Never silently regenerate or edit bundled `.i16`/JSON data; update
  data, docs, tests and manifest together if a source is intentionally changed.
- `HiveTerra/data/synthetic-saddle.json` is explicitly synthetic; keep it
  labelled as such and never present it as Earth data.

## Conventions and gotchas

- Browser JS files are hand-written ES5 style (`var`, `function`, IIFE/UMD
  wrappers) with no imports; preserve that style. Node test files use modern
  syntax. Keep the browser code dependency-free and fully offline (no CDN,
  no external tile/font calls, no third-party JS).
- UMD pattern attaches globals (`HiveTerraSolver`, `HiveTerraTerrain`,
  `HiveTerraGlobe`, `HiveTerraGlobeRender`) and also `module.exports` for Node.
  Preserve both when editing. Script load order matters: regional loads
  `solver.js`, `terrain.js`, `app.js`; globe loads `globe-core.js`,
  `globe-render.js`, `globe.js`.
- Tests stub the DOM in Node (`vm` sandbox) using element IDs and exact
  text patterns (e.g. `IGLD85`, `Canvas2D fallback`, `3.5`, `No local
  simulation`, `1 s`). Changing UI text/IDs or readout formats can break tests.
- `app.js` guards preset races with a `loadSequence` counter; on initial lake
  load failure it falls back to the synthetic preset and alerts. Keep alerts
  as the error surface (browser smoke asserts no unexpected dialogs).
- Rendering colors are tested: no-data renders `[85,85,85]`, lake source cell
  `[8,39,61]`, globe ocean background `[7,15,27]`. The globe CPU fallback is
  capped at 480 px on its longest side; WebGL uses no depth/stencil and
  `low-power`, and falls back to Canvas2D if shader/context creation fails.
- Globe manifest validation rejects unexpected chunk filenames, row indices,
  lengths, DOI, bounds and hashes; `verifySHA` is skipped gracefully when
  `crypto.subtle` is unavailable (insecure origin), while structural checks
  still run.
- Python importers are offline-testable (functions `parse`/`export` or
  `export_grid`), bounded to explicit small regions/responses, reject
  overwriting inputs, and default to **not** downloading anything unless
  `--remote` is passed. `import_lake_michigan.py` requires GDAL/NumPy and must
  run under a Python with `osgeo` (usually `/usr/bin/python3`).
- The water renderer is visual-only; never change solver physics, terrain data
  or volume accounting for shading. New backends must keep the CPU fallback,
  dispose GPU resources, preserve `[85,85,85]` no-data and `[8,39,61]`
  reservoir/source colours, stay dependency-free (no React/Three.js/CDN) and be
  covered by Node mock compile/fallback tests plus the optional browser audit.
  `water-render.js` must be loaded after `terrain.js` and before `app.js`.
- README and `docs/` are the normative statements on limitations and
  attribution. Preserve the "not a validated flood forecast / not for
  navigation or engineering" caveats when editing UI text or docs.
