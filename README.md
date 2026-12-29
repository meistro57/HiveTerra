# HiveTerra

A science-grounded interactive water-level and surface-flow visualizer.
HiveTerra now includes a small **real historical survey-derived terrain
patch** near Illinois Beach on Lake Michigan, alongside the synthetic
saddle for solver tests. The terrain is immutable. **It is not a validated
flood forecast, a live water-level observation or engineering-grade model.**

## Status: measured region, global navigation atlas and cinematic water renderer

The default 60 × 50 grid covers 1.2 km × 1 km at 20 m spacing, derived
from the NOAA/USACE 2012 coastal DEM (InPort 64447). Of 3,000 cells, 2,995
contain elevations and five are missing data; 100 valid cells form a
prescribed offshore reservoir. Heights are IGLD85 metres. The initial
reference is the 176 m Lake Michigan chart low-water datum, not today's
observed lake surface. See [source metadata, reproducible import, data
limitations and datum review](docs/lake-michigan-data.md).

The **Earth globe** is a separate continuous navigation atlas with 259,200
actual GEBCO 2025 sampled elevation values, progressive visible-band streaming
within a bounded cache, verified WGS84↔UTM16N horizontal transforms, explicit
no-coverage readouts, a lightweight WebGL renderer and selectable Canvas2D
low-power fallback. Orbit/zoom, inspect coordinates and verified coverage
boundaries, and fly directly from the globe into Illinois Beach's 3D shoreline
or 2D regional simulation (with deterministic round-trip return). See
[globe data, attribution and reproduction](docs/globe-data.md) and
[Mission 009 geospatial navigation & compatibility report](docs/atlas-navigation.md).
The globe is navigation only — not a global inundation model or fake global
high-resolution terrain.

The separate `HiveTerra/data/synthetic-saddle.json` fixture is explicitly
synthetic; never confuse it with measured Earth data.

Mission 005 adds an **illustrative cinematic water renderer** to the regional
map: depth-dependent colour, directional ripples, shoreline foam, analytic
sky/sun reflections and solver-flux-modulated shading. Backends are WebGPU,
WebGL2 and a capped CPU Canvas2D fallback, selectable explicitly or chosen
automatically. It renders the existing solver state without changing terrain,
water volume or navigation. Labelled hypothetical storm-surge (+0.5 m) and
ice-melt sea-level (+0.8 m) presets are included; global sea level is not
automatically equivalent to Great Lakes levels. Shading is not calibrated
optics, a physical wave or current model, or a validated flood forecast. See
[rendering architecture, backends, budgets and limitations](docs/water-rendering.md).

## Tiled regional terrain manifest

Mission 007 adds a reproducible, datum-safe regional manifest and four-tile
20 m extension around the existing Illinois Beach grid (60 × 200 cells,
1.2 × 4.0 km) sourced from two pinned NOAA/USACE 2012 NCMP 1 m tiles. The
existing 20 m grid remains the known-good `r0c0` fixture; three new tiles
use only valid source contributors, keep no-data null, separate render LOD
descriptors from the simulation grid, and carry SHA-256 checksums. The
northward Wisconsin coverage gap is documented rather than filled; USGS 3DEP
(NAVD88) and NCEI bathymetry (~90 m, lake low-water datum) were reviewed
and not silently mixed. See [sources, manifest, loader/cache and limits](docs/regional-tiles.md)
and open [the coverage view](HiveTerra/regions.html) through a local server.

## Hydrodynamics laboratory (Mission 018)

[Open the hydrodynamics laboratory](HiveTerra/hydro-lab/) for an isolated,
CPU-first synthetic shallow-water research prototype: explicit mass and
momentum, nonnegative depth, Audusse hydrostatic reconstruction with HLL
finite-volume flux, closed-wall volume ledger, bounded CFL substeps, optional
Manning friction, and deterministic synthetic tanks (flat still basin, smooth
ripple, sloping basin, two basins with low sill and shallow beach). Canvas2D
diagnostic views show actual evolving depth, surface elevation and computed
velocity vectors; transport and playback are separate from the numerical CFL
timestep. Lake-at-rest, small standing-wave analytical wave speed/symmetry and
grid convergence, Ritter dry-bed dam-break wet/dry convergence, sill overflow
and disconnected-dry-terrain tests are included. This is a synthetic
educational prototype, not a flood/tsunami/impact-wave forecast or calibrated
Lake Michigan prediction; the production solver, data and cockpit are
untouched. See [method references, benchmark tables, screenshots and limits](docs/hydrodynamics-lab.md).

## Measured-terrain hydrodynamics laboratory (Mission 019)

[Open the measured-terrain hydrodynamics laboratory](HiveTerra/measured-hydro-lab/)
for an isolated research demonstration coupling the verified historical
Illinois Beach 20 m survey tile to the CPU shallow-water reference core. The
adapter validates exact manifest file/subset checksums, preserves datum/mask/
provenance semantics (no-data stays blocked and never zero-filled), maps IGLD85
elevations reversibly to a documented local 176 m reference, initializes still
water only through connected valid cells from an explicitly hypothetical
reference level, separates prescribed offshore reservoir cells from evolving
terrain, and uses conservative flux-accounted reservoir boundary exchange with
a closed-domain reference mode. Controlled hypothetical rise/fall scenarios,
run/pause/step/reset, target/rate/playback controls, depth/surface/momentum
views, actual computed velocity arrows, live volume/boundary ledger, CFL/dt,
wet area, peak speed, stop/rejection flags, survey metadata and a
renderer-independent snapshot contract are included. The production solver,
data, renderer and cockpit are untouched; this is not current conditions,
local flood-hazard prediction, a forecast, engineering or safety tool, and
IGLD85 chart datum is not global mean sea level. See
[method, checksums, benchmarks, screenshots and limits](docs/measured-hydrodynamics.md).

## Living 3D shoreline — actual hydrodynamic snapshots (Mission 020)

Open the opt-in feature at
[`HiveTerra/landscape/?living=1`](HiveTerra/landscape/?living=1) or choose
**Living water** in the new Living water control group on the existing 3D
Shoreline Observatory. The default stable redistribution mode remains
unchanged. Living mode consumes strictly validated
`hiveterra-hydro-snapshot-v1` snapshots from the measured-terrain
hydrodynamics core and renders actual time-varying surface elevation,
wet/dry footprint, prescribed reservoir separation, no-data cutaways and
computed wet-cell current arrows through the existing camera, atmosphere,
terrain materials and quality presets. Controlled hypothetical hold/rise/fall,
closed-domain reference, run/pause/step/reset, target/rate/playback and snapshot
cadence controls, scientific inspection modes, reduced motion and the Canvas2D
diagnostic fallback are included. A fixed 1 simulated-second quantum driver
keeps physics/ledger bit-identical across quality tiers, playback and render
cadence; stale snapshot generations are rejected and no hidden resets occur.
Flow-aligned ripples/tracer streaks/foam are illustrative shader effects, not
resolved breaking waves or measured foam; historical 2012 survey-derived
hypothetical scenarios are educational only — not a forecast, current
condition, flood-hazard, engineering or safety tool and not global sea-level
prediction. See [validation, controls, evidence screenshots, benchmark and
limits](docs/living-shoreline.md).

![Living 3D shoreline active rise with computed current arrows](docs/living-shoreline-desktop-after.jpg)

## 3D Shoreline Observatory (Mission 006 & 008)

[Open the 3D shoreline](HiveTerra/landscape/) in the deployed or locally served site. Explore the measured Illinois Beach terrain with physically inspired day/night atmosphere and aerial-perspective haze, illustrative procedural coastal materials, depth/clarity-dependent water optics, restrained derivative-filtered ripples, near-shore foam, smooth orbit-to-coastal flyover, camera presets, fullscreen/PNG capture, and honest valid/no-data cutaway walls around the 5 omitted survey cells. Four quality tiers (**Pocket**, **Balanced**, **Ultra**, **Cinematic**) scale pixel budgets and optional planar reflection / HDR post-processing passes independently of the conservative water ledger, with an interactive **Canvas2D fallback** when WebGL2 is unavailable. Procedural terrain detail is illustrative (not measured land cover or photorealistic imagery at 20 m survey resolution). See [build, architecture and scientific limitations](experiments/landscape/README.md).

![Rendered Shoreline Observatory desktop preview](docs/shoreline-preview.jpg)

![Shoreline Observatory golden-hour coastal flyover](docs/shoreline-coastal-preview.jpg)

## Layout

- `HiveTerra/index.html` — regional UI and controls
- `HiveTerra/globe.html` — interactive Earth atlas
- `HiveTerra/globe-core.js`, `globe-geo.js`, `globe-render.js`, `globe.js` — data, geodesy/streaming/handoff, sphere geometry, rendering and interaction
- `HiveTerra/data/globe/` — pinned GEBCO-derived 0.5° navigation data
- `scripts/import_gebco_globe.py` — reproducible bounded global sample import
- `HiveTerra/app.css` — styling
- `HiveTerra/app.js` — controls, terrain import, run loop and renderer fallback wiring
- `HiveTerra/terrain-tiles.js` — Mission 007 regional manifest validation, seam/overlap checks, bounded tile loader/cache and LOD guard
- `HiveTerra/hydro-core.js` — Mission 018 experimental 2D shallow-water finite-volume core (hydrostatic reconstruction + HLL, wet/dry, active/reservoir masks, reservoir flux ledger, CFL, diagnostics)
- `HiveTerra/hydro-terrain.js` — Mission 019 verified survey adapter (checksums, datum/mask semantics, local vertical mapping, connected initial fill, snapshot contract)
- `HiveTerra/measured-hydro-lab/` — Mission 019 isolated measured-terrain hydrodynamics lab (hypothetical-level experiments, diagnostics, velocity vectors)
- `experiments/landscape/src/living.mjs` — Mission 020 snapshot validation/mapping, stale snapshot gate and deterministic fixed-quantum living stepper
- `experiments/landscape/` — Three.js shoreline observatory source/tests; `HiveTerra/landscape/` is the bundled view with opt-in Living water snapshot rendering, computed current arrows, reservoir/wet masks and Canvas2D fallback
- `HiveTerra/hydro-lab/` — standalone synthetic hydrodynamic tank diagnostic page (Canvas2D actual state, velocity vectors, transport and ledger)
- `HiveTerra/regions.html`, `regions.js`, `regions.css` — tiled manifest provenance/coverage view
- `scripts/import_coastal_tiles.py` — stdlib-only bounded NOAA 2012 NCMP tiled importer (explicit HTTP Range or local originals)
- `HiveTerra/data/lake-michigan-region.json`, `data/regions/` — regional tile manifest, new measured tiles and checksums
- `HiveTerra/water-render.js` — Mission 005 cinematic water shading, CPU/WebGL2/WebGPU backends and quality profiles
- `HiveTerra/terrain.js` — v1/v2 parsing and provenance validation
- `HiveTerra/tiles.js` — Mission 007 datum-safe regional tile manifest validator, seam checker, LOD 0/LOD 1 separator and bounded LRU tile loader with cancellation
- `HiveTerra/data/lake-michigan-illinois-beach.json` — 20 m historical measured-source grid (known-good South fixture)
- `HiveTerra/data/coastal-tiles/` — Mission 007 verified two-tile Illinois Beach corridor manifest (`manifest.json`), adjacent North (Zion Shore) 20 m tile, and 40 m render-only LOD 1 previews
- `scripts/import_lake_michigan.py`, `scripts/import_coastal_north_tile.py` — bounded, reproducible GDAL and pure-stdlib north-tile GeoTIFF importers
- `HiveTerra/solver.js` — illustrative conservative four-neighbour exchange solver (`validate` + `createSimulation`), also
  loadable from Node for headless checks
- `HiveTerra/data/synthetic-saddle.json` — synthetic demo terrain
  (format `hiveterra-grid-v1`)
- `tests/test_hiveterra.py` — stdlib-only Python checks of the grid format
  and the JS asset identifiers
- `tests/terrain-tiles.test.cjs`, `tests/test_import_coastal_tiles.py`, `tests/tiles.test.cjs`, `tests/test_import_coastal_north_tile.py` — manifest, loader/cache, seam/overlap, importer and checksum tests
- `tests/hydro-core.test.cjs`, `experiments/hydrodynamics-lab/benchmark.mjs`, `tests/hydro_lab_browser_audit.mjs` — hydrodynamic core/benchmark tests and optional software-headless browser audit
- `tests/hydro-terrain.test.cjs`, `experiments/measured-hydrodynamics/benchmark.mjs`, `tests/measured_hydro_lab_browser_audit.mjs` — measured-terrain adapter/replay/ledger/snapshot tests and desktop/mobile software-headless audit
- `experiments/landscape/test/living.test.mjs`, `tests/living_shoreline_browser_audit.mjs`, `docs/living-shoreline.md` — Living water snapshot validation/stale gating/ledger invariance/fallback tests and desktop/mobile software-headless audit

## Run the demo

Open through a local static server (the app fetches the demo terrain, so a
bare `file://` load will not work):

```sh
cd HiveTerra
python3 -m http.server 8000
# open http://localhost:8000 (regional) or http://localhost:8000/globe.html
```

Select the measured Lake Michigan preset (default) or the synthetic test
terrain. The panel displays source, survey date, resolution, datum and
no-data count; the official metadata link is available without exposing local paths.

### Controls

- **Mode** — lake fixed for measured regional grids; legacy synthetic grids support ocean or lake
- **Target boundary level** (m), **rise rate** (m/h), **playback speed**
- **Scenario preset** — Manual, hypothetical storm surge (+0.5 m) or hypothetical ice-melt sea level (+0.8 m); offsets are illustrative, not Great Lakes forecasts
- **Run / Step / Reset**
- **View** — illustrative water depth or exchange-speed proxy
- **Renderer** — Auto (WebGPU → WebGL2 → CPU), WebGPU, WebGL2, or CPU canvas
- **Render quality** — Auto (device-aware), High, Balanced, Performance (mobile / Pi)
- **Terrain import** — legacy v1 or the specialized provenance-bearing v2 JSON format

## Test

```sh
/usr/bin/python3 -m unittest discover -s tests -v
# GDAL importer tests require python3-gdal and python3-numpy; otherwise skip.
node --test tests/*.test.cjs
# Optional real browser: pip install playwright; install Chromium separately
# or set CHROMIUM_BIN to your existing executable.
python3 tests/browser_smoke.py
python3 tests/globe_browser_smoke.py
python3 tests/water_render_browser.py
node tests/landscape_browser_audit.mjs
node tests/living_shoreline_browser_audit.mjs
(cd experiments/landscape && npm test)
node tests/atlas_navigation_audit.mjs
node tests/observatory_browser_audit.mjs
node tests/cinematic_earth_audit.mjs
# Mission 013 repeatable build-lock, water-ledger invariance, context-loss & cross-view visual gate:
node scripts/verify_graphics.mjs --skip-browser
node scripts/verify_graphics.mjs --rebuild-check
```

See [docs/graphics-verification.md](docs/graphics-verification.md) for execution-mode classification (`native-gpu`, `software`, `unsupported-gpu`, `fallback`), golden visual contracts, software-headless reports, and the real-hardware operator checklist (A5000, RTX 3050 laptop, mobile, Raspberry Pi).

Python checks the synthetic grid, asset contract and offline GDAL import fixtures. Node tests the actual
JS solver (including water accounting, barrier/overflow, bounds, source
masks and simulation time), the water shader math/backends/fallback chains
(including mock WebGL2/WebGPU compile failure and resource disposal) and a
DOM-stub browser-glue integration check. The optional Playwright smokes use
a local server and real Chromium, including a mobile viewport, boot, controls,
uploaded masked terrain, rendered canvas variance and forced CPU fallback.

## Solver model and water accounting

Mission 002 replaces the prototype's reverse dry-cell transfer/clipping
with explicit conservative four-neighbour exchange. Water moves from
the higher free surface towards lower cells, with a weir-style heuristic,
capped by donor volume, receiver capacity and pairwise equalization.
Initialization is counted once as `initialVolume`. Subsequent reservoir
exchange is separately recorded as `sourceAdded` and `sourceRemoved`.
The residual shown by the UI is:

```text
water volume - (initial volume + source added - source removed - other boundary out)
```

Other boundary out is retained for compatibility and is zero in this
scheme: transfer capacity is limited before moving water rather than
clipping overflow out of existence. Boundary reservoirs can drain on
falling levels; legacy lake zero-mask cells and v2 explicit reservoir cells
are excluded from simulated volume and their bed acts as a sill. Legacy
ocean mode prescribes the domain edge. The v2 format explicitly separates
no-data (0), simulated terrain (1), and source reservoirs (2); no-data is
impermeable and cannot feed the solver. Measured reset initializes connected
below-reference terrain without water in isolated depressions. The
default reservoir exchange cap is the existing illustrative 0.05 m³/s
per exposed cell (`buildup: 0` allows unlimited exchange). Terrain
arrays are defensively copied. A boundary ramp in metres per simulated
hour uses actual integrated time, not wall-clock time.

The exchange-speed view is a **proxy**, not a measured or validated
flow velocity. This is an illustrative grid redistribution model, not
a momentum-solving or validated flood model. No quantitative accuracy,
storm-surge prediction, engineering or safety decisions are justified.
The accepted mass-balance regressions use a tolerance of 1e-6 m³ plus
1e-12 times the cumulative accounted volume for the synthetic tests.

## Roadmap

- [Mission 002 — solver/browser foundation (#4)](https://github.com/meistro57/HiveTerra/issues/4): conservative exchange, water ledger, correct browser boot, rise/playback independence.
- [Mission 003 — Lake Michigan measured terrain (#5)](https://github.com/meistro57/HiveTerra/issues/5): first NOAA/USACE historical shoreline subset and datum-safe v2/import pipeline. USGS and GEBCO remain separate sources for future validated transformations and globe work.
- [Mission 004 — Earth globe navigation (#6)](https://github.com/meistro57/HiveTerra/issues/6): pinned GEBCO-data globe, spherical WebGL/Canvas rendering, geographic picking and explicit Illinois Beach handoff.
- [Mission 005 — cinematic water rendering (#3)](https://github.com/meistro57/HiveTerra/issues/3): illustrative real-time water shading with WebGPU/WebGL2/CPU fallbacks, solver-flux-modulated ripples/foam, depth colour and labelled controls.
- [Mission 007 — tiled coastal terrain ingestion (#16)](https://github.com/meistro57/HiveTerra/issues/16): new reproducible stdlib importer, regional manifest with four tiles, checksum/seam/overlap checks, bounded cancellable tile loader/cache, documented coverage blocker and displayed provenance/coverage. The existing 20 m grid remains the known-good fixture; render LODs stay separate from simulation input.
- [Mission 018 — hydrodynamics laboratory (#33)](https://github.com/meistro57/HiveTerra/issues/33): isolated CPU shallow-water reference core and synthetic tank lab.
- [Mission 019 — measured-terrain hydrodynamics (#36)](https://github.com/meistro57/HiveTerra/issues/36): verified 20 m survey adapter, local IGLD85 reference mapping, conservative reservoir boundary ledger, hypothetical level experiments and snapshot contract.
- [Mission 020 — living 3D shoreline (#38)](https://github.com/meistro57/HiveTerra/issues/38): opt-in validated snapshot rendering in the existing 3D shoreline, fixed 1 s deterministic solver quanta, actual surface/wet footprint, computed current arrows, illustrative flow-aligned shader effects, Canvas2D fallback and software-headless desktop/mobile evidence.

Mission 005's renderer is visual-only: it does not add a momentum-solving
hydrodynamic or wave model, lake-wide multi-source mosaic or live observed
water level. Its hypothetical storm-surge and ice-melt sea-level presets are
labelled illustrative offsets; global sea level is not automatically a Great
Lakes lake-level prediction. Reflections, foam, ripples and palette choices
are illustrative artistic approximations; hardware GPU performance on phones
and Raspberry Pi still needs real-device verification. [Future wave-tank
research (#9)](https://github.com/meistro57/HiveTerra/issues/9) is a separate
numerical-model investigation.

## License

MIT for code (see [LICENSE](LICENSE)). Survey data retains attribution and
limitations described in [the dataset notes](docs/lake-michigan-data.md).
