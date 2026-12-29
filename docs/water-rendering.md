# Cinematic water rendering (Mission 005)

Mission 005 adds an illustrative real-time water renderer to the regional
simulation (`HiveTerra/index.html`). It uses the existing immutable terrain,
the solver's water depth array and the solver's exchange-speed flux proxy.
It does **not** change the solver, terrain data, water accounting or the globe
atlas. The renderer is visual only: it is not calibrated optics, a physical
wave model, a measured velocity/current field, a live lake observation, a flood
forecast or navigation/safety evidence.

## What is rendered

The regional view shades water in real time with:

- **Depth-dependent colour and bed visibility** — shallow water is translucent
  turquoise over the terrain bed, blending to darker blue at depth.
- **Directional ripples** — a multi-wave analytic normal field advected by a
  fixed wind direction and animated at wall-clock speed. The existing solver
  speed proxy (`sim.speed`) scales ripple amplitude/speed and shoreline-foam
  intensity; it is not a flow-direction or velocity measurement.
- **Shoreline foam** — animated value-noise lace in shallow wet cells, boosted
  by the solver flux proxy. Dry terrain and deep water do not get foam.
- **Reflections** — Fresnel mixing toward a procedural sky gradient plus a sun
  specular highlight from the animated ripple normal. These are analytic
  sky/sun reflections, not a planar screen-space mirror of 3D geometry.
- **Special-cell rules preserved** — no-data stays blocked grey
  `rgb(85,85,85)`; legacy `v1` source cells and below-level `v2` prescribed
  reservoirs stay dark blue `rgb(8,39,61)`; dry terrain, contour overlays,
  selection highlight, readouts and speed-proxy view remain available.
- **Gradual rise and playback independence** — the solver still raises/lowers
  water only from the target level and rise rate (metres per simulated hour)
  over actual integrated simulation time. Ripple animation uses separate
  wall-clock time, so changing playback speed does not change the ripple clock
  or water-level rise per simulated hour.

## Backends and fallback chain

`HiveTerra/water-render.js` exposes one UMD module (`HiveTerraWaterRender`) with
three renderer implementations:

| Backend | Path | Notes |
|---|---|---|
| WebGPU | `createWebGPURenderer()` (async) | Inline WGSL fullscreen pipeline, two `rgba32float` data textures (terrain + per-frame water), one 48-byte uniform buffer, one draw call. CPU remains active while WebGPU initializes. |
| WebGL2 | `createWebGL2Renderer()` | Inline GLSL ES 3.00 fullscreen shader, `texelFetch` on two `RGBA32F` textures, one fullscreen triangle draw call. Compile/link failures return `null` and fall back. |
| CPU Canvas2D | `createCpuRenderer()` | Pure JS per-pixel shading into a reduced-resolution ImageData, then scaled to the map canvas. Capped resolution and FPS by quality profile. |

Auto selection tries WebGPU → WebGL2 → CPU. Explicit renderer selection still
falls back safely (and reports the fallback in `#renderStatus`). Selection logic
(`pickBackend`) is pure and unit-tested. WebGL context loss and WebGPU device
loss trigger a CPU fallback; switching renderers or leaving the page calls
`dispose()` to delete textures, buffers, programs and devices.

WebGPU checks shader compilation info before creating the pipeline; WebGL2
checks shader compile and program link status. Failures are caught, resources
cleaned up and the next backend is tried. Renderer status is shown above the
regional view (`#renderStatus`).

### Data flow

1. `app.js` keeps the existing solver state (`sim.depth`, `sim.speed`,
   `sim.sea.level`).
2. `water-render.js` packs static terrain `[elevation, cellState, 0, 0]` once per
   grid and dynamic water `[depth, speed, 0, 0]` into reusable `Float32Array`
   buffers (terrain upload is cached; water is updated per rendered frame).
3. A fullscreen triangle samples the grid with manual bilinear interpolation
   when all four neighbours are simulated cells, and nearest sampling at
   special/edge cells.
4. The regional `#map` remains a 2D canvas for overlays and selection; GPU
   backends render into an offscreen canvas that is drawn onto `#map`.

## Performance budgets and device adaptation

Auto quality inspects `navigator.hardwareConcurrency`, `navigator.deviceMemory`,
mobile/Raspberry Pi user-agent hints and `prefers-reduced-motion`:

| Profile | GPU max canvas side | CPU max canvas side | Max render FPS | CPU FPS |
|---|---|---|---|---|
| High | 1440 px | 384 px | 60 | 24 |
| Balanced | 1024 px | 288 px | 45 | 16 |
| Performance (mobile / Pi) | 640 px | 192 px | 30 | 10 |

- Device pixel ratio is clamped to `[1, 2]`.
- Rendering uses one fullscreen draw call per frame, no external textures/HDRI/
  font/CDN assets, no per-frame typed-array reallocations in the hot CPU loop,
  and reusable GPU uniform/padded-upload buffers.
- Simulation stepping continues independently of render throttling; readouts
  and drawing update at the active render cadence.
- `prefers-reduced-motion` freezes ripple time at a static frame and selects
  the performance profile.

There is no build step, package manager, React, Three.js or third-party shader
dependency. Existing global UMD scripts remain dependency-free.

## Engineering-skill review: webgl-pro-max

We reviewed `https://github.com/deveshpunjabi/webgl-pro-max` as an optional
shader/visual-verification reference. Its Three.js/React/R3F-specific paths and
migrations were **not** adopted because HiveTerra has no dependencies, build
step or React and must stay lightweight. Useful practices adapted:

- Procedural shading concepts (Fresnel rim, value noise, analytic reflection)
  as self-contained shaders instead of external textures/HDRI/CDN assets.
- Performance budgets: clamp DPR to `[1, 2]`, minimize draw calls (one
  fullscreen triangle), avoid per-frame CPU allocations in the hot path, and
  scale resolution/FPS for low-power devices.
- Visual verification: a non-blank canvas pixel-variance check and
  console/shader-error capture in the optional browser audit
  (`tests/water_render_browser.py`) and mock shader compile/link/fallback tests.
- Resource lifecycle: explicit `dispose()` for GPU objects, context/device-loss
  fallback, and `prefers-reduced-motion` static rendering.

## Verification

```sh
node --test tests/water-render.test.cjs
node --test tests/*.test.cjs
/usr/bin/python3 -m unittest discover -s tests -v
# Optional real browser (Playwright + Chromium):
python3 tests/water_render_browser.py
python3 tests/browser_smoke.py
```

`tests/water-render.test.cjs` covers:

- CPU shaded special cells, depth colour, ripples, foam, reflections, speed view
  and non-mutation of terrain/solver state.
- Texture packing/reuse and quality/backend selection matrices.
- Shader source structure (GLSL ES 3.00/WGSL, no external URLs or dependencies).
- Mock WebGL2 compile/link failure fallback, context-loss callback, draw calls
  and resource deletion; mock WebGPU pipeline/texture creation, old-texture
  destruction, device destruction and WGSL compile-error rejection.
- Conservation and gradual rise: rendering never changes solver elapsed time,
  volume or mass balance; different playback step chunking yields the same
  gradual level rise.

`tests/app.test.cjs` exercises the DOM-stub browser glue, including the
hypothetical scenario presets, manual-override reset and terrain reloading.
`tests/browser_smoke.py` (optional) uses a mobile touch viewport to tap the
canvas for cell selection and to exercise the scenario select alongside boot,
run/pause/step/reset, masked import, lake and speed views. Playwright is not
installed in every environment; real low-power Pi and hardware touch testing
still require a device run.

`tests/water_render_browser.py` is optional (requires Playwright + Chromium).
It checks rendered-canvas unique colours and luminance variance, backend status,
explicit WebGL2 selection (exercising real shader compilation when WebGL2 is
available), explicit CPU rendering, performance quality and a forced
no-WebGL2/no-WebGPU CPU fallback with no page/shader console errors. Headless
Chromium/SwiftShader verifies compilation and rendering correctness, not native
hardware GPU FPS; real desktop/mobile/Raspberry Pi performance still requires
device testing.

## Hypothetical scenario presets

The regional page has a `Scenario preset (hypothetical)` selector. Presets
change only the hypothetical target level and rise rate; they never edit
terrain, solver physics, source data or the water ledger.

| Preset | Target relative to local reference | Rise rate | Scientific basis and label |
|---|---|---|---|
| Manual / custom | Current slider value | Current slider value | Default; editing either slider returns here |
| Hypothetical storm surge | +0.5 m | 0.5 m/h | Illustrative order-of-magnitude storm-surge/seiche offset, not a site forecast |
| Hypothetical ice-melt sea level | +0.8 m | 0.1 m/h | Rounded IPCC AR6 WGI SSP5-8.5 2100 global mean sea-level median (0.77 m; likely 0.63–1.01 m relative to 1995–2014) |

The local reference is the 176 m IGLD85 chart low-water datum for the measured
v2 grid (not today's observed lake level), or the existing default target for
legacy/synthetic grids. Loading terrain or importing a file returns the
selector to Manual. Gradual rise and fall still come from the solver's target
level and rise-rate integration over simulated time; presets are not
instantaneous level snaps and do not bypass the solver's step limits.

### Sources checked and interpretation limits

- **Global sea-level context (ice-melt preset):** IPCC AR6 Working Group I
  Summary for Policymakers B.5.3 reports likely global mean sea-level rise by
  2100, relative to 1995–2014, of 0.28–0.55 m (SSP1-1.9) and 0.63–1.01 m
  under SSP5-8.5 (median 0.77 m in Chapter 9, Table 9.9). Chapter 9 attributes
  rise primarily to thermal expansion and glacier/ice-sheet mass loss. The
  +0.8 m preset rounds the SSP5-8.5 2100 median for illustration only. It is
  not a Great Lakes lake-level projection, a prediction for this shoreline,
  or a timing estimate; the 0.1 m/h rise rate is arbitrary pacing.
  Sources: [IPCC AR6 WGI Summary for Policymakers](https://www.ipcc.ch/report/ar6/wg1/chapter/summary-for-policymakers/),
  [Chapter 9](https://www.ipcc.ch/report/ar6/wg1/chapter/chapter-9/),
  [SPM PDF](https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_SPM.pdf),
  [Chapter 9 PDF](https://www.ipcc.ch/report/ar6/wg1/downloads/report/IPCC_AR6_WGI_Chapter09.pdf).
- **Storm-surge context:** Lake Michigan short-period water-level events are
  wind- and pressure-driven seiches, storm surge and meteotsunamis whose
  amplitude depends on storm track, wind fetch and shoreline location. NOAA
  NWS Chicago documented an approximately 1.5 ft (~0.46 m) amplitude seiche at
  Calumet Harbor on 22 August 2007; As-Salek and Schwab (2004) report observed
  Great Lakes oscillations up to 1.5 m with periods under 2 h; Bechle et al.
  (2015) report a 0.62 m annual meteotsunami return level at Calumet Harbor;
  Bechle et al. (2016) report Great-Lakes-wide 1-year and 10-year return levels
  of 0.83 m and 1.3 m. The +0.5 m preset is an illustrative mid-range offset
  for those short-period fluctuations, not a site forecast, return-period
  estimate, observed high-water mark or validated hydrodynamic simulation.
  Sources: [NWS Chicago 22 Aug 2007](https://www.weather.gov/lot/2007aug22),
  [As-Salek & Schwab 2004](<https://ascelibrary.org/doi/10.1061/(ASCE)0733-950X(2004)130:1(45)>),
  [Bechle et al. 2015](https://agupubs.onlinelibrary.wiley.com/doi/full/10.1002/2015JC011317),
  [Bechle et al. 2016](https://www.nature.com/articles/srep37832),
  [NOAA Ocean Service seiche overview](https://oceanservice.noaa.gov/facts/seiche.html).
- **Not equivalent to Great Lakes levels:** global mean sea level is not a
  uniform offset for the Great Lakes. NOAA GLERL describes Great Lakes water
  levels as responding to net basin supply (precipitation on the lakes plus
  runoff minus evaporation) and outflow, with a Lake Michigan–Huron monthly
  mean range of about 1.9 m since 1918; short-period wind/weather effects can
  temporarily vary levels across a lake by several metres. A global sea-level
  scenario must not be read as a Lake Michigan prediction or as automatically
  equivalent to a change in Great Lakes levels. Sources:
  [NOAA GLERL Water Levels](https://www.glerl.noaa.gov/data/wlevels/),
  [NOAA GLERL water-level variability summary](https://www.glerl.noaa.gov/blog/2025/06/23/great-lakes-water-levels-down-from-record-highs-of-2017-2020/).

## Labels and limitations

- The UI labels the shading as illustrative; the data notice still states that
  water levels are hypothetical and not a validated flood forecast.
- Ripples/foam/reflections are artistic approximations driven by a stylized
  wind direction and the solver's exchange-speed proxy. They do not predict
  wave heights, currents, surf, water quality or flood timing.
- The speed view is the existing solver flux proxy, not a measured velocity.
- No global or regional inundation model, live observation, engineering flood
  risk, navigation or safety use is implied. Dataset attribution/limitations in
  [`docs/lake-michigan-data.md`](lake-michigan-data.md) and
  [`docs/globe-data.md`](globe-data.md) still apply unchanged.
