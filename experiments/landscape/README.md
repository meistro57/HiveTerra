# Shoreline Observatory — measured regional 3D view (Mission 006 & 008)

Launch `HiveTerra/landscape/` from the regional map or Earth atlas. This
independent view uses exactly the checked-in historical NOAA/USACE 20 m
Lake Michigan raster and the existing conservative regional solver. It
does not share the other page's transient run state or alter its solver,
source data or water accounting.

## What is rendered

- **Measured terrain & watertight cutaways**: The 3D terrain connects
  valid 20 m cell-center samples with triangles and strictly omits
  triangles touching the 5 no-data cells. Outer cutaway walls expose
  illustrative glacial sand/till strata around the survey perimeter, while
  internal valid/no-data boundaries receive dedicated slate cutaway walls
  and recessed neutral-gray (`#555555`) hatched gap plates so missing
  survey coverage is never hidden or interpolated. The dark display plinth
  is visually distinct from measured terrain.
- **Procedural shoreline materials (illustrative)**: Elevation relative to
  the 176 m IGLD85 datum, true unexaggerated metric slope, local ridge/swale
  curvature, and live proximity to the current water surface drive coherent
  procedural sand, wet-swash, coastal dune-grass, and bluff-scarp detail
  with derivative-filtered micro-normals and specular anti-aliasing. **This
  procedural tint and surface detail is not measured land cover, aerial
  imagery, or photorealistic terrain** (the underlying survey is 20 m
  samples). No external imagery or paid assets are used.
- **Depth/clarity water optics & reflections**: Water meshes are built
  exclusively for valid wet solver cells and wet prescribed reservoir cells
  at the individual free-surface elevation (`bed + depth + 0.025 m` display
  offset to avoid coplanar z-fighting), plus a translucent cutaway curtain
  along valid wet outer perimeter edges. Beer-Lambert spectral absorption
  reacts to cell depth and the user Clarity slider, revealing shallow
  submerged lakebed topography while deepening to Great Lakes cobalt-indigo
  offshore. Restrained multi-scale directional ripples are strictly
  derivative-filtered (`fwidth`) to prevent distant shimmer, paired with
  Schlick Fresnel sky reflections, analytic sun/moon specular glint,
  optional planar bluff reflections (Ultra/Cinematic), and near-shore foam
  only along true wet-to-dry shoreline edges (never at no-data or exterior
  borders).
- **Shared atmosphere & day/night lighting**: One physically inspired
  Rayleigh/Mie atmosphere module drives the camera-tethered sky dome,
  distance-gated aerial perspective haze, water Fresnel reflection, and
  sun/moon directional + hemisphere lighting across Golden Hour, Clear
  Midday, Blue Twilight, and Moonlit Night (or continuous sun elevation
  `-0.25..1.35 rad`).
- **Camera experience, accessibility & capture**: Includes an authored
  orbit-to-coastal **Flyover** tour, five scale-derived presets (**Orbit**,
  **Coastal**, **Bluff & gaps**, **Offshore**, **Plan**; keys `1`–`5`),
  single-stage transitions that yield immediately to user pointer/touch/key
  input, `touch-action: none` with one-finger orbit and two-finger
  dolly/pan, spatial bounds preventing seabed clipping, **Fullscreen**
  toggle (`F`), and **Capture PNG** export. Under
  `prefers-reduced-motion: reduce`, decorative ripple/foam motion freezes,
  damping disables, and camera presets/flyover snap immediately.

## Quality tiers & fallback (independent of numerical state)

Render quality never alters solver steps, wet-cell counts, or water-ledger
accounting (verified bit-for-bit in both Node and browser tests):

| Tier | Pixel cap | Max DPR | Target FPS | Wave bands | High-tier passes |
| --- | ---: | ---: | ---: | ---: | --- |
| **Pocket** (phone / Pi default) | 600,000 | 0.85 | 30 | 3 | Analytic sky only, 0 extra RTs |
| **Balanced** (desktop default) | 1,250,000 | 1.35 | 60 | 5 | Analytic sky + full terrain micro-detail, 0 extra RTs |
| **Ultra** | 2,000,000 | 1.75 | 60 | 6 + micro | Half-res planar reflection RT (single scene tree) + horizon relief shadows |
| **Cinematic** | 2,800,000 | 2.00 | 60 | 6 + micro | Planar reflection RT + single-pass HDR highlight bloom, vignette & single-owner ACES tone map |

An **Inspection mode** selector exposes the no-post baseline alongside
material/foam masks, depth/elevation fields, resolved normals, and
valid/no-data boundary diagnostics. If WebGL2 is unavailable or loses
context, the viewport switches automatically to an interactive **Canvas2D
shoreline fallback** that preserves all solver controls, drag-to-rotate
viewing, and explicit `[85, 85, 85]` missing-coverage cells, while keeping
the links to the regional flow map, Earth atlas, and Offshore lab intact.

## Opt-in Living water mode (Mission 020)

Open `HiveTerra/landscape/?living=1` or choose **Living water** in the new
Living water control group. The default stable redistribution mode is
unchanged. Living mode validates `hiveterra-hydro-snapshot-v1`
(`src/living.mjs`) against the parsed 3D survey grid (dimensions, 20 m spacing,
origin/bounds, IGLD85 176 m local mapping, file/subset checksums, coverage,
masks, null no-data, reservoir separation, bed agreement, ledger/residual and
diagnostics), then renders actual snapshot surface elevation, wet/dry footprint,
prescribed reservoir separation, no-data cutaways and computed wet-cell current
arrows through the existing Three.js scene, camera, atmosphere, terrain
materials and quality presets. It adds a nearest snapshot wet-mask texture for
terrain wetness, a preallocated current-arrow LineSegments layer, optional
illustrative flow-aligned ripples/tracer streaks/foam only inside valid wet
active cells, and snapshot-aware Canvas2D fallback rendering/arrows.

The deterministic stepper advances in fixed 1 simulated-second quanta; playback
changes how many whole quanta are requested per real frame and snapshot cadence
(100/200/500 ms bounded) changes render sync frequency, never physics. At equal
integrated model time the ledger/state is bit-identical across quality tiers,
playback and cadence (Node + browser tests). Stale snapshot generations/elapsed
updates are rejected; mode toggles preserve state (no hidden resets). Flow
shader effects are illustrative (not resolved breaking waves/foam), arrows show
actual depth-averaged computed model velocity, and the mode is a historical
2012 survey-derived educational demonstration — not a forecast, flood-hazard,
engineering or safety claim. No worker is used (bounded 3,000-cell grid; no
measured worker benefit demonstrated); GPU acceleration remains separate.

Living controls/scenarios/query parameters, evidence screenshots, benchmark
metrics, 2D-vs-3D snapshot agreement and limitations are documented in
[`docs/living-shoreline.md`](../../docs/living-shoreline.md). Screenshots:
[`docs/living-shoreline-desktop-before.jpg`](../../docs/living-shoreline-desktop-before.jpg),
[`docs/living-shoreline-desktop-after.jpg`](../../docs/living-shoreline-desktop-after.jpg),
[`docs/living-shoreline-mobile-after.jpg`](../../docs/living-shoreline-mobile-after.jpg).

## Build, test and verification

Three.js `0.188.0` is pinned and bundled locally with esbuild (zero runtime
CDN or external assets).

```sh
cd experiments/landscape
npm ci
npm test
npm run build
cd ../..
node tests/landscape_browser_audit.mjs
node tests/living_shoreline_browser_audit.mjs
python3 -m http.server 8000
```

Open `http://localhost:8000/HiveTerra/landscape/`.

### Verification notes & timing caveats

- Node tests (`experiments/landscape/test/model.test.mjs`) run against the
  tracked solver, terrain parser, and measured Illinois Beach raster:
  geometry, watertight outer + internal no-data cutaways, exact water
  heights, bit-for-bit water-ledger identity across all four quality tiers,
  atmosphere continuity, camera flyover/reduced-motion behavior, Canvas2D
  fallback `[85, 85, 85]` no-data rendering, and self-contained shader
  stitching.
- Real-Chromium verification (`tests/landscape_browser_audit.mjs`) checks
  zero console/page/shader errors, pixel contrast across lighting presets,
  camera presets, no-post baseline, lakebed reveal, elevated water levels,
  cross-tier water-ledger identity, Canvas2D fallback, 390×844 phone
  viewport (auto-Pocket, zero horizontal overflow), and HTTP 200 nav links.
- **Timing caveat**: Automated headless Chromium audits in this environment
  run on **software SwiftShader WebGL2** (`ANGLE Vulkan SwiftShader`), which
  validates shader compilation, visual correctness, and CPU draw-call
  submission overhead, **not real hardware GPU frame rates**. Real-device
  GPU FPS and physical touch feel on phones and Raspberry Pi should be
  measured separately on target hardware.

Sources: `docs/lake-michigan-data.md`, NOAA InPort 64447, and the original
measured dataset provenance. No external visual assets were used.
