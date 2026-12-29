# Hydrodynamics Laboratory — Momentum, Wetting/Drying and Shallow-Water Benchmarks (Mission 018)

`HiveTerra/hydro-lab/` is a standalone, synthetic educational research prototype
for the original shallow-water question behind HiveTerra. It is **separate**
from the production conservative redistribution solver, measured terrain,
cockpit and graphics backends: no existing solver equation, terrain dataset,
renderer or route was replaced, and the experimental engine is not integrated
into production. The only production-page change is an optional navigation link
in `HiveTerra/index.html`.

> **Scope and warning:** Every tank is synthetic and educational. This is not a
> flood, tsunami, impact-wave or infrastructure-failure forecast, not a
> navigation/engineering tool and not a calibrated Lake Michigan prediction. No
> real impact source, infrastructure failure or real-world damage scenario is
> modelled.

## Numerical method

Pure numerical core: `HiveTerra/hydro-core.js` (UMD `HiveTerraHydro`, also
require-able in Node). Standalone diagnostic view: `HiveTerra/hydro-lab/`.

- **Model:** 2D depth-averaged shallow-water equations in conservation form
  with explicit mass/depth `h` (m), momentum `hu, hv` (m²/s) and bed elevation
  `b` (m); `g = 9.81 m/s²`; lengths m, velocities m/s, time s.
- **Finite-volume flux:** first-order explicit finite volume with **Audusse et
  al. (2004) hydrostatic reconstruction** at cell interfaces and **HLL
  approximate Riemann flux** (Toro 2001). Reconstructed depths are clipped
  nonnegatively above the higher bed at a face, and a consistent hydrostatic
  pressure source uses the cell's own reconstructed face depths.
- **Well-balanced:** a horizontal lake at rest on flat or sloped/bumpy closed
  beds remains at rest to roundoff (tested).
- **Wet/dry handling:** dry cells have zero depth and zero momentum; dry faces
  carry zero mass flux; no water is fabricated or spread across disconnected
  dry terrain. Reconstructed momentum uses `h u, h v` from wet states; tiny
  negative depths below `1e-9 m` are counted roundoff and zeroed, while larger
  negative depths or non-finite states stop the solver with an explicit
  instability error — material error is never silently clamped away.
- **Boundaries/ledger:** closed reflective walls (zero mass flux; hydrostatic
  normal momentum pressure) with explicit volume ledger (`initialVolume`,
  `currentVolume`, `boundaryOut`, `sourceAdded=0`, `sourceRemoved=0`,
  `residual`). No source/sink or open boundary is included in this prototype.
- **Time integration:** adaptive bounded **CFL substeps**:
  `dt <= cfl * min(dx,dy) / max(sqrt(g h) + |u|)`, default `cfl = 0.45`,
  `maxSubsteps` bounded per call (default 64, max 512). Requested time larger
  than the bounded substep budget is reported as clamped (`maxSubsteps limit
  reached`), not silently integrated in one jump. Stop conditions include
  non-finite states, negative material depth, CFL timestep below a configured
  minimum, and bounded grid/input limits.
- **Optional friction:** semi-implicit Manning bed friction (`n = 0, 0.01,
  0.03` selectable) with `u`/`v` scaled by `1 / (1 + g n² |U| dt / h^(4/3))`.
  `n=0` is inviscid except numerical dissipation.
- **Diagnostics:** volume ledger/residual, minimum depth, peak speed, wet
  cell count/area/fraction, last numerical timestep, last/observed CFL, wet/dry
  roundoff count, instability flag/stop reason, and optional unit-density
  energy terms:
  `KE = Σ 0.5 h (u²+v²) dx dy`, `PE = Σ g (h b + 0.5 h²) dx dy` (bed datum,
  unit density). Numerical dissipation and Manning friction are expected to
  reduce total energy; this is an internal model check, not a forecast metric.

### Authoritative method references

- Audusse, E., Bouchut, F., Bristeau, M.-O., Klein, R., Perthame, B. (2004),
  “A fast and stable well-balanced scheme with hydrostatic reconstruction for
  shallow water flows,” *SIAM Journal on Scientific Computing* 25(6),
  2050–2065. <https://doi.org/10.1137/S1064827503431090>
- Toro, E. F. (2001), *Shock-Capturing Methods for Free-Surface Shallow Flows*,
  Wiley. (HLL approximate Riemann solver and shallow-water wave structure.)
- LeVeque, R. J. (2002), *Finite Volume Methods for Hyperbolic Problems*,
  Cambridge University Press. <https://doi.org/10.1017/CBO9780511791253>
  (conservation laws, CFL, monotone schemes and dam-break wave structure.)
- Ritter, A. (1892), “Die Fortpflanzung der Wasserwellen,” *Zeitschrift des
  Vereines Deutscher Ingenieure* 36(33), 947–954. (Exact dry-bed dam-break
  solution used as the wet/dry analytical reference.)

## Synthetic test tanks

All parameters are fixed, deterministic and bounded in `HiveTerra/hydro-core.js`
(`TANK_NAMES`, default ≤ 32,768 cells; UI offers 48–128 cells across with
square-cell adjusted rows):

| Tank | Geometry / initial state | Purpose |
| --- | --- | --- |
| `flat-still` | Flat bed, uniform 1.0 m depth, zero momentum | Lake-at-rest sanity / zero drift |
| `smooth-ripple` | Flat closed basin, 1.0 m depth + small smooth Gaussian surface perturbation (0.025 m) | Small smooth wave propagation/reflection, deterministic replay, energy/friction checks |
| `slope` | Sloping bed (`b = 0.25 x/W`), initial 0.42 m water column near the low side | Spreading on a slope and wet/dry change |
| `sill-overflow` | Two basins separated by a low smooth sill (peak 0.14 m); water initially in left basin | Overflow/pooling into right basin, closed-wall mass conservation |
| `shallow-beach` | Shallow sloping beach (`b = 0.55 x/W`), initial left water column | Advancing/receding wet/dry shoreline |

## Benchmark evidence

Reproduce (Node, zero dependencies):

```sh
node experiments/hydrodynamics-lab/benchmark.mjs
node --test tests/hydro-core.test.cjs
node tests/hydro_lab_browser_audit.mjs
```

`docs/hydro-benchmark.json` stores the generated quantitative report. Key
results from the committed run:

### Lake at rest (sloped/bumpy bed, 40 × 20, 2 s)

- `maxMomentum = 6.25e-16`, `maxSurfaceError = 2.22e-16 m`,
  `residual = 9.99e-16 m³` — well-balanced to machine precision.

### Small standing-wave analytical benchmark (closed basin, amplitude 0.001 m, H=1 m)

- Analytical mode `h(x,t) = H + A cos(kx) cos(ωt)`, `k = 2π/W`,
  `ω = k√(gH)`, period `0.319275 s`, wave speed `3.13209 m/s`.
- Measured period from zero crossings: `0.319412 s` (relative error
  `4.27e-4`); measured wave speed `3.13075 m/s` (relative error `4.27e-4`).
- Symmetry: mirror error `0` across all refinement runs; y-uniformity holds.
- Grid convergence against the linear analytical solution at half period
  (L2 depth error, 4 rows):

| Cells across | L2 error (m) | Observed order |
| --- | --- | --- |
| 32 | 9.95e-5 | — |
| 64 | 5.45e-5 | 0.868 |
| 128 | 2.86e-5 | 0.930 |

First-order convergence is expected for this first-order finite-volume scheme
and is demonstrated with decreasing errors and positive observed orders.

### Ritter dry-bed dam-break benchmark (`H=0.5 m`, `t=0.15 s`, 2 rows)

Initial discontinuity at `x=1 m`; analytical dry-bed rarefaction/front
(`front = 1.66442 m`). Normalized L1 depth error, front lag and volume
residual:

| Cells across | L1 error / analytic volume | Front error (m) | Volume residual (m³) | Min depth (m) |
| --- | --- | --- | --- | --- |
| 60 | 0.02654 | +0.0189 | 2.22e-16 | 0 |
| 120 | 0.01774 | -0.0394 | -5.55e-17 | 0 |
| 240 | 0.01136 | -0.0603 | -1.11e-16 | 0 |

Positivity holds (min depth exactly 0), mass is conserved to machine
precision, dry cells remain dry, and the wet front converges toward the
analytical front with first-order-style error decrease.

### Overflow, wetting/drying and disconnected dry terrain

- `sill-overflow` (80 × 12, 4 s): wet cells grow 312 → 960; right basin gains
  360 wet cells; volume residual `-1.78e-15 m³`; min depth ≥ 0.
- `shallow-beach` (80 × 20, 1.2 s): wet cells 360 → 1320; residual
  `-2.22e-16 m³`; min depth ≥ 0.
- Custom disconnected basin behind a 1.0 m high wall remains exactly dry after
  5 s of left-basin sloshing (tests assert no water appears there).
- Manning friction test: frictional total energy is lower than frictionless at
  equal elapsed time, with both mass residuals near machine zero.
- Invalid inputs (nonfinite values, negative depth, mismatched arrays, bad
  dimensions, bad CFL/limits, zero-depth nonzero momentum, bad tanks) are
  rejected; forced CFL-below-minimum sets an explicit instability stop flag
  rather than clamping.

## Browser diagnostic view

Open `http://localhost:8000/hydro-lab/` from a local static server. The
standalone page (`HiveTerra/hydro-lab/index.html`, `hydro-lab.css`,
`hydro-lab.js`) renders actual computed state on Canvas2D:

- selectable synthetic tanks and bounded 48–128 cell resolutions;
- depth, surface-elevation (`b+h`) and computed speed/momentum views; wet cells
  are colored, dry terrain shows bed color, closed-wall boundaries are outlined;
- vector arrows show actual computed wet-cell velocity `(hu/h, hv/h)` scaled to
  current peak speed (no synthetic decoration arrows);
- Start/Pause, single 0.05 simulated-second step, Reset, playback speed
  independent of the adaptive CFL timestep, optional Manning friction, optional
  velocity arrows;
- live readouts for simulated time, numerical dt/CFL, volume/boundary/source
  ledger, minimum depth, peak speed, wet area, optional energy check and
  stability state.

### Browser verification classification

`tests/hydro_lab_browser_audit.mjs` runs headless Google Chrome under software
ANGLE/SwiftShader and saves `docs/hydro-lab-audit.json` plus screenshots:

- [`hydro-sill-overflow-preview.jpg`](hydro-sill-overflow-preview.jpg) — sill
  overflow early state with vector arrows and wet/dry terrain;
- [`hydro-shallow-beach-preview.jpg`](hydro-shallow-beach-preview.jpg) — shallow
  beach surface-elevation view with dry beach and receding/advancing front.

The audit verifies changing canvas pixels from real solver state, all five
tanks, flat-basin rest, overflow growth, mass residual, positivity, diagnostic
views not altering physics, transport controls, bounded resolution and zero
page/console errors. This is **software-headless verification**; native
hardware GPU/phone/Raspberry Pi FPS was not tested, and this CPU-first lab does
not use GPU acceleration.

## Assumptions, limitations and next steps

- Hydrostatic, depth-averaged, single-layer shallow-water equations: no
  dispersion, wave breaking, impact dynamics, vertical structure, turbulence
  closure, sediment transport, Coriolis, atmospheric forcing or infrastructure.
- First-order HLL + hydrostatic reconstruction is diffusive; wet/dry fronts and
  wave amplitudes depend on grid resolution and tolerance. It is well-balanced
  and positivity-preserving in the tested regime, not a high-order production
  model.
- Closed walls only; no real boundary conditions, source/sink terms, measured
  bathymetry or calibration. Synthetic tanks cannot predict real flood, tsunami
  or Lake Michigan impact waves.
- Future measured-terrain evaluation requires separate review: validated
  bathymetry/CRS/datum ingestion, open/closed boundary specification, friction
  calibration, higher-order well-balanced/positivity-preserving schemes,
  convergence and sensitivity studies, and authoritative benchmark comparison.
  GPU acceleration is a separate optional follow-up after CPU credibility.
