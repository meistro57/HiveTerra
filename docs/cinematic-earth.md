# Cinematic Earth: Imagery, Atmospheric Lighting & Progressive Globe Layers (Mission 017)

Mission 017 upgrades HiveTerra's orbital view (`HiveTerra/index.html` and `HiveTerra/globe.html`) from a coarse 0.5° global false-color sphere into an explorer-grade **Planetary Observatory** with verified NASA Blue Marble natural-color imagery, progressive LOD streaming, realistic solar shading with day/night twilight terminator, a thin Rayleigh blue atmospheric limb, and optional seam-free 3D procedural clouds — while keeping GEBCO 2025 scientific elevation, NOAA/USACE IGLD85 measured grids, the conservative water solver, and the water ledger strictly independent and unchanged.

---

## Authoritative Source, Licensing & Attribution

| Field | Value |
|---|---|
| **Dataset** | NASA Blue Marble Next Generation — Shaded Relief & Bathymetry (`BlueMarble_ShadedRelief_Bathymetry`, July 2004 composite) |
| **Authoritative Archive** | NASA Earth Observatory / EOSDIS GIBS WMTS (`https://gibs.earthdata.nasa.gov/wmts/epsg4326/best/BlueMarble_ShadedRelief_Bathymetry/default/500m/{z}/{row}/{col}.jpeg`) |
| **Projection / CRS** | `EPSG:4326` (WGS84 Plate Carrée equirectangular, `-180°..+180°`, `-90°..+90°`) |
| **License / Terms** | **NASA Public Domain** — open U.S. government Earth observation imagery; free to redistribute offline with attribution. Zero paid map services, zero API keys, zero runtime external tile calls. |
| **Access Date** | `2026-12-29` |
| **Manifest & Checksums** | [`HiveTerra/data/earth-imagery/manifest.json`](../HiveTerra/data/earth-imagery/manifest.json) (records exact byte lengths and SHA-256 digests for the offline baseline and every LOD 1 & LOD 2 tile) |
| **Scientific Boundary** | Imagery is strictly a **visual layer** (`visualOnly: true`). It never replaces GEBCO 2025 elevations or local 20 m IGLD85 grids, never alters solver volume accounting, and never depicts hypothetical flood scenarios as observed events. |
| **Cloud Layer Status** | **Illustrative procedural 3D spherical FBM clouds** with an explicit ON/OFF switch (`Clouds`) and automatic freeze under `prefers-reduced-motion`. Explicitly labelled *not live weather*. |

---

## Reproducible Build Instructions

[`scripts/import_earth_imagery.py`](../scripts/import_earth_imagery.py) defaults to offline mode (never downloading without `--remote`), rejects writing into input directories, enforces a 16 MiB download safety cap, and produces deterministic JPEG tiles + SHA-256 manifest:

```sh
# Reproduce the bounded NASA EOSDIS GIBS pack (56 bounded tiles: 50 z=3 global + 6 z=5 Great Lakes):
/usr/bin/python3 scripts/import_earth_imagery.py --remote \
  --access-date 2026-12-29 \
  --output /tmp/hiveterra-earth-imagery

# Offline deterministic test (no network access):
/usr/bin/python3 -m unittest tests/test_import_earth_imagery.py -v
```

### Bundled Progressive Asset Budget

- **LOD 0 Offline Baseline (`base-1024x512.jpg`)**: `80.3 KiB` — loads immediately on boot so Earth never appears blank even offline.
- **LOD 1 Global Progressive Tiles (`lod1/r{0..3}_c{0..7}.jpg`)**: `32` tiles (`4×8`, `512×512` each → `4096×2048` global resolution, `1,069 KiB` total across the full globe; initial orbital view fetches only the visible hemisphere).
- **LOD 2 Verified Regional Detail (`lod2/z5_r{4..5}_c{9..11}.jpg`)**: `6` native NASA GIBS `z=5` tiles (`512×512`, exact `9° × 9°` each → `20,480×10,240` global equivalent, ~1.9 km/px) covering the Great Lakes / Illinois Beach corridor (`-99°..-72° E, 36°..54° N`, `139 KiB` total). Regions outside this corridor remain cleanly on LOD 1 global imagery with explicit status disclosure — zero invented satellite imagery.

---

## Progressive LOD, Cancellation & Fallback Architecture

- **[`HiveTerra/globe-imagery.js`](../HiveTerra/globe-imagery.js)**:
  - Strict manifest validator (`hiveterra-earth-imagery-v1`).
  - Spherical angular-distance tile visibility (`visibleTiles`) handling **antimeridian wrap (`-180°/+180°`)** and **polar views (`|lat| > 65°`)**.
  - Bounded LRU cache (`maxCachedTiles: 24` desktop / `16` mobile, `maxCacheBytes: 4 MiB` / `2 MiB`), bounded concurrency (`maxConcurrent: 4`), and immediate `AbortController` cancellation of non-visible tiles during rapid orbit/zoom.
- **[`HiveTerra/globe-render.js`](../HiveTerra/globe-render.js)**:
  - Seamless `WRAP_S = REPEAT` global equirectangular texture (`uImagery`) → **zero antimeridian seam**.
  - Dedicated regional high-res patch texture (`uDetail`) blended smoothly inside `uDetailBounds = [-99, 36, -72, 54]`.
  - Independent GEBCO 2025 scientific elevation texture (`uSurface`), selectable cleanly via `Natural` | `Elevation` | `Hybrid`.
  - Directional solar shading (`Daylight`, `Terminator`, `Flat`), smooth twilight scattering, subtle ocean specular glint, thin Rayleigh atmospheric Fresnel rim & outer halo, and optional seam-free 3D spherical procedural clouds.
  - Full **Canvas2D low-power fallback parity** (`480 px` cap, natural/elevation/hybrid layers, directional terminator, atmospheric rim, and optional clouds).

---

## Side-by-Side Baseline vs. Cinematic Earth Captures

### Desktop (`1440×900`)

| Baseline (coarse 0.5° GEBCO) | New: Natural Earth + Atmosphere + Clouds |
|---|---|
| ![Baseline Desktop](cinematic-earth-audit/before-desktop-1440x900.jpg) | ![Natural Earth Desktop](cinematic-earth-audit/after-desktop-01-natural.jpg) |

| Scientific Elevation Layer (GEBCO 2025) | Day/Night Orbital Terminator |
|---|---|
| ![Elevation Layer](cinematic-earth-audit/after-desktop-02-elevation.jpg) | ![Day Night Terminator](cinematic-earth-audit/after-desktop-03-terminator.jpg) |

| Zoomed Great Lakes LOD 2 (~1.9 km/px) + Illinois Beach Marker | Low-Power Canvas2D Fallback (non-blank) |
|---|---|
| ![Great Lakes LOD 2](cinematic-earth-audit/after-desktop-04-zoom-greatlakes-lod2.jpg) | ![Low Power Canvas2D](cinematic-earth-audit/after-desktop-05-lowpower-canvas2d.jpg) |

### Mobile (`390×844`, `0 px` horizontal overflow)

| Baseline Mobile | New: Natural Earth Mobile | New: Terminator Mobile |
|---|---|---|
| ![Baseline Mobile](cinematic-earth-audit/before-mobile-390x844.jpg) | ![Natural Mobile](cinematic-earth-audit/after-mobile-01-natural.jpg) | ![Terminator Mobile](cinematic-earth-audit/after-mobile-02-terminator.jpg) |

---

## Diagnostics & Benchmark Report (#22 Contract)

> **Software-headless disclaimer:** The metrics below were measured on **WSL2 Linux Headless Chromium with SwiftShader Vulkan software rendering (`software` mode)** for correctness, alignment, memory bounds, and visual regression verification only. **They are NOT native hardware GPU FPS benchmarks.** Real-hardware receipts (A5000 work PC, RTX 3050 laptop, mobile, Raspberry Pi) are tracked separately under [`docs/graphics-verification.md`](graphics-verification.md).

- **Receipt:** [`docs/cinematic-earth-audit/software-benchmark.json`](cinematic-earth-audit/software-benchmark.json)
- **Execution Mode:** `software` (WebGL via ANGLE SwiftShader) + verified `fallback` (`Low-power Canvas2D`, `480×281`)
- **Initial Payload (root `/` to first crisp LOD 1 frame):** `~1.68 MiB` total (`~823 KiB` imagery tiles + `506 KiB` GEBCO bands + JS/CSS/Lake Michigan JSON; zero `landscape.bundle.js` downloaded on `/`)
- **Bounded Texture Memory:** `~15.0 MiB` max on desktop (`2048×1024` global RGBA atlas + `1536×1024` Great Lakes LOD 2 RGBA patch + `720×360` GEBCO RGBA), automatically halved (`1024×512` atlas) on mobile/compact screens and `<= 1.5 MiB` on low-power Canvas2D.
- **Software-Headless Frame Timings (20 frames, SwiftShader):** ~`20 browser FPS` (`p50: 50.0 ms`, `p95: 50.1 ms` — software rasterizer bound).
- **Layout & Invariants:** `desktopOverflowPx: 0`, `mobileOverflowPx: 0`, `consoleErrors: 0`, `pageErrors: 0`, `loadedLod2: 6/6`, antimeridian `179.5° E` verified seamless, water ledger unchanged.
