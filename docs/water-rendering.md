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

`tests/water_render_browser.py` is optional (requires Playwright + Chromium).
It checks rendered-canvas unique colours and luminance variance, backend status,
explicit WebGL2 selection (exercising real shader compilation when WebGL2 is
available), explicit CPU rendering, performance quality and a forced
no-WebGL2/no-WebGPU CPU fallback with no page/shader console errors. Headless
Chromium/SwiftShader verifies compilation and rendering correctness, not native
hardware GPU FPS; real desktop/mobile/Raspberry Pi performance still requires
device testing.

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
