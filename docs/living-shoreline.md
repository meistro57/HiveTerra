# Living 3D Shoreline — measured hydrodynamic snapshots (Mission 020)

The existing Shoreline Observatory (`HiveTerra/landscape/`) now has an
**opt-in Living water** mode that renders the validated
`hiveterra-hydro-snapshot-v1` state from the measured-terrain hydrodynamics
path into the existing Three.js `0.188.0` scene. The default mode remains the
stable conservative redistribution solver; production solver, measured survey
bytes, renderer engine, camera, lighting and quality presets are reused and the
stable mode is untouched. Historical 2012 survey-derived hypothetical scenarios
only — **not current conditions, not a forecast, local flood-hazard,
engineering or safety tool**. IGLD85 chart datum (176 m) is not global mean sea
level.

## Opt-in route and controls

Open the opt-in route directly:

```sh
cd HiveTerra && python3 -m http.server 8000
# http://localhost:8000/landscape/?living=1
```

Or select **Living water — validated snapshot hydrodynamics** in the new
**Living water** control group on the normal Shoreline Observatory page.
Default remains **Stable redistribution (default)**.

Living controls:

| Control | Purpose |
| --- | --- |
| **Water simulation mode** | `Stable redistribution (default)` or opt-in `Living water` |
| **Hypothetical scenario** | `Hold 176.0 m`, `Rise +0.3 m`, `Fall −0.3 m`, or custom |
| **Boundary context** | Prescribed open reservoir (conservative boundary ledger) or closed-domain reference |
| **Living target / rate** | Bounded hypothetical target 175.5–176.5 m IGLD85 and rate 0–2 m/sim h |
| **Playback** | Simulated seconds per real second (60×–1,200×); independent of physics quanta |
| **Snapshot cadence** | 10 Hz / 5 Hz / 2 Hz (100 / 200 / 500 ms) render-snapshot sync; independent of adaptive CFL substeps |
| **Start / Pause living**, **Step 60 s**, **Reset living** | Run, pause, exact-integer-simulated-second step, explicit reset |
| **Computed current arrows** | Optional 3D/Canvas2D arrows from solver wet-cell `(hu/h, hv/h)` at sampled wet active cells only |
| **Illustrative flow ripples / tracers / foam** | Optional shader effects aligned to snapshot velocity only inside valid wet active cells; distinguished from physical state |
| Existing camera, lighting, clarity, quality, inspection modes | Reused unchanged; physical state is identical across presets |

Query parameters: `living=1` (or `waterMode=living`), `livingScenario=hold|rise|fall|custom`,
`livingBoundary=reservoir|closed`, `livingTarget=...`, `livingRate=...`,
`livingPlayback=...`, `livingCadence=...`, `livingArrows=0`, `livingFlow=0`.
The existing `reducedMotion=1` / `prefers-reduced-motion` support freezes
decorative shader animation while state/reset/step controls still work.

## Snapshot adapter and validation (`experiments/landscape/src/living.mjs`)

`adaptHydroSnapshot(snapshot, parsedGrid)` strictly validates before any render
state is touched:

- versioned format `hiveterra-hydro-snapshot-v1` (rejects wrong format);
- exact grid dimensions/spacing (20 m), origin, bounds, row-order/mapping,
  bounded cell limit ≤ 16,384 cells;
- `EPSG:5609` IGLD85 vertical datum, local 176 m reference and exact reversible
  mapping string; verified source `fileSha256` / `subsetSha256` matching the
  3D parsed survey provenance;
- coverage counts and masks (`valid/active/wet/no-data/reservoir`) with only
  `0/1` values and exactly one class per cell; dimensions must agree;
- no-data cells must keep `null` bed/depth/surface/velocity and never be wet
  (missing bed is never treated as zero or an open connection);
- prescribed reservoir cells are distinct, finite, zero-velocity, and never
  active-wet; active wet cells require positive depth; dry active cells require
  zero velocity (no fabricated velocity);
- bed elevations must agree with every measured 3D terrain cell; local/IGLD85
  mapping and `surface = bed + depth` must agree; current volume must equal the
  depth integral;
- provenance, limitations, boundary mode (`reservoir`/`closed`), boundary
  exchange, ledger residual, diagnostics, elapsed time, wet area, peak speed
  and flags are validated for consistency; error/instability snapshots are
  rejected;
- snapshot arrays are copied/mapped from core south-to-north orientation to the
  survey grid's north-to-south row order (`core j -> survey row rows-1-j`)
  without mutating the input snapshot.

`createSnapshotGate()` provides generation tokens and monotonic elapsed checks
to reject stale async snapshot deliveries, stale generations and invalid
payloads while preserving the last accepted state. Transitions also guard the
async tile/manifest load with a monotonically increasing token; switching back
to stable while loading ignores stale completions.

## Deterministic physics and bounded snapshot cadence

- The Living water driver wraps `HydroTerrain.createMeasuredSimulation` in a
  fixed **1 simulated-second quantum** stepper (`createLivingStepper`). Each
  quantum integrates exactly 1 s through the hydro core's adaptive CFL
  substeps; playback changes how many whole quanta are requested per real
  frame, and snapshot cadence changes how often a render snapshot is built.
  Neither quality tier nor cadence nor playback changes the substep policy for
  a quantum, so at equal integrated model time the physical state and ledger
  are bit-for-bit identical (verified in Node across chunking/quality and in
  browser across all four quality tiers, cadence 100/200/500 ms and playback
  60×/300×/1,200×).
- **No hidden resets:** physics only resets on explicit user reset / scenario /
  boundary / target / rate changes (controls rebuild and reset visibly) or
  `resetLiving`; periodic snapshots and mode toggles preserve elapsed time and
  ledger. Switching stable ↔ living preserves the living snapshot/elapsed.
- **Bounded rendering cadence:** snapshots are built at the selected cadence
  (default 100 ms, bounded 50–1,000 ms), independent of the adaptive numerical
  timestep. `LivingReadout` reports solver elapsed vs rendered snapshot elapsed,
  wet cells, boundary in/out, residual and flags separately.
- **No worker:** the selected measured grid (3,000 cells) and snapshot
  validation/build fit comfortably on the main thread; a worker was not added
  because no measured benefit was demonstrated and synchronous deterministic
  parity is simpler. GPU acceleration remains a separate follow-up.
- **Resource/fallback bounds:** water mesh geometry is bounded to valid wet
  active + prescribed reservoir cells; arrow geometry is preallocated at
  `cols*rows*6` vertices; `wetMaskTex` is one 60×50 nearest RGBA texture. WebGL
  resource disposal includes the mask texture and arrow geometry/material.
  Context loss falls back to the interactive **Canvas2D diagnostic renderer**,
  which consumes the same validated snapshot, preserves all 5 explicit
  `[85,85,85]` no-data cells, and draws computed current arrows on wet active
  cells only.

## What the 3D scene renders from the snapshot

- **Actual time-varying surface elevation** per valid cell: water vertices use
  `snapshot.surfaceElevationIgld85 - 176 + 0.025 m` display offset; the water
  footprint is exactly the snapshot `wetMask` active cells plus the separate
  prescribed reservoir boundary cells. There is no uniform water plane or
  target-height overlay. Dry active cells have no water geometry; no-data cells
  are never emitted and keep their cutaway/plates from the existing terrain.
- **Reservoir / closed-boundary context:** prescribed reservoir cells are
  rendered with snapshot depth/surface, zero velocity, a distinct tinted hatch
  and damped foam; closed-domain reference reports zero exchange and labels the
  HUD/readout accordingly. Closed landward/no-data walls remain disclosed.
- **Wet/dry terrain footprint:** terrain wet-swash/submerged shading samples a
  nearest per-cell snapshot wet mask texture in Living water mode (the solver
  mask is the sole authority; stable mode retains its existing level-based
  shading).
- **Computed current arrows:** arrows are generated from the snapshot's actual
  per-cell velocity `(velocityEastU, velocityNorthV)` mapped to model east/-north
  × `-z`; no arrows are drawn at rest or on dry/no-data cells. Magnitude and
  direction scale are illustrative, the direction/magnitude source is the
  numerical state.
- **Illustrative flow-aligned shader effects:** only inside valid wet active
  cells, when enabled, ripples and streak/foam tints align with snapshot flow
  direction/magnitude (`uLivingMode`/`uLivingFlow` uniforms). They are
  decorative procedural shading, not measured foam or resolved breaking waves,
  and never modify depth or volume. No interpolation crosses no-data or into dry
  terrain; geometry is built per 20 m cell.
- **Stable mode unchanged:** `uLivingMode=0` retains the existing illustrative
  swell; the existing stable camera/lighting/quality/debug paths continue to
  pass the previous landscape audit and ledger-invariance tests.

## Evidence (software-headless Chrome)

Reproduce:

```sh
cd experiments/landscape
npm ci && npm test && npm run build
cd ../..
node tests/landscape_browser_audit.mjs
node tests/living_shoreline_browser_audit.mjs
node --test tests/*.test.cjs
/usr/bin/python3 -m unittest discover -s tests -v
```

Machine-readable: [`docs/living-shoreline-audit.json`](living-shoreline-audit.json).
Classification: **software-headless** (`Google Chrome` + `ANGLE Vulkan
SwiftShader`, CPU shallow-water + WebGL2/Canvas2D). **Native hardware GPU /
phone / Pi FPS was not measured and is not claimed.**

| Check | Result |
| --- | --- |
| Initial Living snapshot (rise scenario, 0 s) | 1,704 wet active cells + 100 prescribed reservoir + 5 no-data null cells; volume 2,746,323.68 m³; residual `0`; water geometry 10,824 vertices; arrows hidden at rest; HUD/readout agree |
| Controlled rise 176.0 → 176.3 m at 0.6 m/h, 1800 s | 1,704 → 1,719 wet cells; geometry 10,824 → 10,914 vertices; `boundaryIn 194,983.97 m³`, `boundaryOut 0`, residual `4.19e-9 m³`; arrows visible; 260.8 ms browser step time (software) |
| Live playback loop (600×, 200 ms cadence, 760 ms wall) | solver 330 s vs rendered snapshot 310 s; 5 bounded snapshots; canvas changed pixels 76/5184 |
| Quality/cadence/playback invariance at 900 s | pocket / balanced / ultra / cinematic + cadence 500/playback 60 + cadence 200/playback 1200 all identical ledger, wet cells 1,713, boundaryIn 91,827.92 m³ and state digest `3568523235` |
| Fall 176.0 → 175.7 m, 1800 s | 1,698 wet cells; `boundaryOut 192,768.80 m³`; residual `5.12e-9 m³` |
| Closed-domain reference, 300 s | 1,704 wet cells; boundary in/out `0/0`; residual `0`; mode `closed` |
| Stable ↔ Living toggle | stable controls re-enabled, stable backend still available; returning to Living preserves elapsed 300 s, digest `4082104076` and identical ledger (no hidden reset) |
| Mobile 390×844 Pocket | zero horizontal overflow; before/after wet 1,704 → 1,719, 10,914 vertices, arrows visible, canvas changed 115 pixels; reduced motion respected |
| Canvas2D fallback Living mode | backend `canvas2d-fallback`; wet 1,704 → 1,719; computed arrows reported; 5 no-data `[85,85,85]` cells preserved by fallback renderer test; visible contrast |
| Backend loss during active Living session | `forceFallback` disposes WebGL cleanly, switches to `canvas2d-fallback` while Living remains active; subsequent 60 s step reaches 360 s with wet 1,706 and residual `3.26e-9 m³`; canvas contrast intact |
| 2D measured lab vs 3D Living snapshot agreement | mapped survey-order digest and ledger exactly identical at 0 s (digest `3852270143`) and 60 s fixed 1 s quanta (digest `4066767158`, ledger `boundaryIn 1,066.77 m³`, residual `3.26e-9 m³`) |
| Existing stable landscape browser audit | still passes (zero console/page errors, ledger invariant across tiers, fallback, mobile overflow 0) |

Screenshots (actual headless captures):
- Desktop before: [`living-shoreline-desktop-before.jpg`](living-shoreline-desktop-before.jpg)
- Desktop rise after (computed arrows + moved wet boundary): [`living-shoreline-desktop-after.jpg`](living-shoreline-desktop-after.jpg)
- Desktop depth/elevation diagnostic: [`living-shoreline-desktop-depth.jpg`](living-shoreline-desktop-depth.jpg)
- Desktop controls/provenance full page: [`living-shoreline-desktop-controls.jpg`](living-shoreline-desktop-controls.jpg)
- Mobile before: [`living-shoreline-mobile-before.jpg`](living-shoreline-mobile-before.jpg)
- Mobile after: [`living-shoreline-mobile-after.jpg`](living-shoreline-mobile-after.jpg)
- Mobile controls full page: [`living-shoreline-mobile-controls.jpg`](living-shoreline-mobile-controls.jpg)
- Canvas2D fallback after rise: [`living-shoreline-fallback-after.jpg`](living-shoreline-fallback-after.jpg)

## Limitations and educational scope

- **Historical survey:** 2012 NOAA/USACE NCMP topobathy lidar-derived 20 m
  grid, accessed 2026-12-29; not current shoreline/terrain/live lake level.
- **Simplified boundaries/model:** closed landward/no-data walls, simplified
  offshore reservoir strip, hydrostatic depth-averaged shallow-water prototype
  without dispersion, wave breaking, turbulence closure, infiltration,
  structures, sediment or atmospheric forcing; Manning friction is zero;
  one-cell wet/dry fronts at 20 m are under-resolved and flagged; no calibration
  or real-world validation.
- **Rendering vs physics:** flow-aligned ripples, tracer streaks, foam and
  reservoir hatch are illustrative shader treatment, not resolved breaking
  waves, measured foam, or physical tracers. Arrows visualize the model's
  depth-averaged computed velocity proxy, not validated real currents.
- **Datum separation:** IGLD85 chart datum is not global mean sea level; no
  sea-level conversion is performed. Hypothetical levels are bounded local
  sandbox offsets.
- **No forecast/engineering/safety claim:** educational research demonstration
  only. Existing production solver, measured data, renderer engine and stable
  mode remain authoritative and unchanged apart from the opt-in mode.
- **Next steps (separate review):** calibrated measured-terrain validation,
  richer friction/infiltration/boundary physics, visual interpolation within
  compatible wet regions if warranted, worker/GPU acceleration only after
  measured benefit and deterministic parity, and independent 3D shoreline
  review.
