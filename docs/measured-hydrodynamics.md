# Measured-Terrain Hydrodynamics Laboratory (Mission 019)

`HiveTerra/measured-hydro-lab/` is an isolated research demonstration that
couples the verified historical Illinois Beach 20 m survey to the CPU
shallow-water reference core from Mission 018. It shows water moving, pooling,
crossing connected valid terrain and receding under small controlled
**hypothetical** water-level changes, with real computed depth and momentum.
The production conservative redistribution solver, measured data, renderer
backends, cockpit and routes are not modified; only an optional navigation link
is added.

> **Educational research demonstration only.** Historical 2012 survey-derived
> terrain; not current conditions, not observed lake levels, not local
> flood-hazard prediction, not a forecast, engineering or safety tool. No
> arbitrary impact source or location-specific damage forecast is modelled.
> Lake Michigan IGLD85 chart datum (176 m) is not global mean sea level and no
> sea-level conversion is performed.

## Measured survey adapter (`HiveTerra/hydro-terrain.js`)

UMD `HiveTerraHydroTerrain` validates the existing verified coastal-tiles
manifest and grid before handing a bounded subset to `HiveTerra/hydro-core.js`:

- **Input checks:** raw JSON text file SHA-256 and byte length match the
  manifest tile `simulation`/region tile entry; survey `subsetSha256` is
  recomputed from little-endian Float32 elevations + validity flags and must
  match both tile and grid provenance. Source data is never modified.
- **Grid:** verified Illinois Beach tiles at actual **20 m** resolution,
  60 × 50 cells (1.2 × 1.0 km), `EPSG:6345` horizontal, `EPSG:5609` (IGLD85)
  vertical, Lake Michigan, chart baseline 176 m. Both `il-beach-0-0` (5 no-data
  cells) and `il-beach-0-1` (32 no-data cells) load through the same checks.
- **Checksum verified for the default `il-beach-0-0` tile:**
  - file SHA-256: `2eedd0e9f6d02f47baaa6c3700a4ec28d38c1ce63df34563d399cc4d0125f7d8` (63,044 bytes)
  - subset SHA-256: `d9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335`
  - counts: 3,000 total = 2,895 active evolving terrain + 100 prescribed
    offshore reservoir + 5 blocked no-data.
- **Rejects:** unavailable/missing tiles, LOD 1/40 m or non-20 m tiles,
  byte/SHA/subset tampering, misaligned dimensions/origin/bounds, unsupported
  vertical/horizontal datums, baseline/units/waterbody mismatch, incomplete
  provenance, no-data with non-null bed (never zero-filled), reservoir bed at or
  above baseline, synthetic/invalid grids, oversized grids (bounded 16,384
  cells), and invalid levels/rates/modes.
- **No-data semantics:** cellType 0 keeps `null` bed in the survey/snapshot and
  becomes an inactive solid wall in the numerical core (`activeMask=0`,
  `noDataMask=1`). The core's finite bed filler for that inactive cell is never
  read for flux/source computations; no-data is never wet or an open
  connection.
- **Reservoir separation:** cellType 2 offshore cells are prescribed boundary
  cells, not evolving volume (`reservoirMask=1`, `activeMask=0`). Their bed is
  preserved for hydrostatic reconstruction; evolving cells and prescribed
  reservoir cells are never mixed.
- **Orientation / spatial mapping:** survey row 0 is north at the manifest
  origin `[433400, 4698400]` m (NW). Core rows run south→north: core
  `(i,j) -> survey (col=i, row=rows-1-j)`, `+x` east, `+y` north. Bounds and
  origin are preserved in every snapshot.
- **Local vertical reference:** absolute IGLD85 elevations are shifted by
  176.0 m for numerical conditioning:
  `z_local = z_IGLD85 - 176.0 m`, reversibly
  `z_IGLD85 = z_local + 176.0 m`. The mapping is exposed in adapted metadata,
  snapshots and tests; 176 m is explicitly a hypothetical chart-datum reference,
  not an observed lake level.

### Initial still water and conservative boundary

- Initial still water at the reference level (default 176.0 m IGLD85) is
  flood-filled only through **valid active cells connected to a wet prescribed
  reservoir cell** with bed below the reference level. Disconnected valid
  depressions remain dry: in the default tile the below-level pocket around
  survey row 13/col 24 behind the no-data/high sill remains exactly dry at rest.
- The offshore reservoir strip is a prescribed-level boundary for the
  shallow-water core. Faces between active cells and reservoir cells use the
  same Audusse hydrostatic reconstruction + HLL flux against a reservoir ghost
  state at the current prescribed level (zero reservoir velocity). The resulting
  mass flux is accumulated into `boundaryIn` / `boundaryOut` so the volume ledger
  closes:
  `residual = volume - (initialVolume + boundaryIn + sourceAdded - sourceRemoved - boundaryOut)`.
- A bounded gradual rise/fall changes the prescribed reservoir level linearly
  over simulated time at the selected rate (metres per simulated hour). Actual
  evolving wet-cell surface elevation can lag; initial, target, prescribed
  boundary level, actual surface range, elapsed simulated time and playback are
  displayed separately.
- **Closed-domain reference mode** disables reservoir exchange (all walls
  closed; `boundaryIn = boundaryOut = 0`). Lake at rest remains at rest and
  volume is exactly conserved; this also isolates closed-wall artifacts
  (landward/open edges and no-data borders are walls; no infiltration, evaporation
  or real open-boundary flow).
- **Stop conditions / flags:** bounded CFL substeps (`cfl=0.45`, `maxSubsteps=64`
  per call, `dtMax=10 s`), non-finite/negative-depth instability stop, CFL below
  minimum, roundoff clip counter (never hides material negatives), mass-ledger
  tolerance, bounded-substep clamp, CFL-exceeded, under-resolved one-cell 20 m
  wet/dry front info, and closed-wall/closed-domain disclosure flags. Errors
  and flags are shown live rather than silently clamping or inventing results.

Method references: Audusse et al. (2004) hydrostatic reconstruction,
<https://doi.org/10.1137/S1064827503431090>; Toro (2001) HLL shallow-water
methods; LeVeque (2002) finite-volume methods,
<https://doi.org/10.1017/CBO9780511791253>; Ritter (1892) dry-bed dam-break
analytical solution. Synthetic tank verification details are in
[`docs/hydrodynamics-lab.md`](hydrodynamics-lab.md).

## Renderer-independent snapshot contract

`HiveTerraHydroTerrain.buildSnapshot(adapted, sim, options)` returns
`hiveterra-hydro-snapshot-v1` without touching any renderer:

```json
{
  "format": "hiveterra-hydro-snapshot-v1",
  "elapsedSimSeconds": 1800,
  "grid": { "cols": 60, "rows": 50, "dx": 20, "dy": 20,
            "originSurveyNW": [433400, 4698400], "bounds": [433400, 4697400, 434600, 4698400],
            "coreRowOrder": "south-to-north", "surveyRowOrder": "north-to-south",
            "mapping": "core (i,j) -> survey (col=i, row=rows-1-j); +x east, +y north" },
  "vertical": { "surveyVerticalDatum": "EPSG:5609", "localReferenceIgld85": 176,
                "mapping": "z_local = z_IGLD85 - 176.0 m; z_IGLD85 = z_local + 176.0 m" },
  "provenance": { "...": "survey product, attribution, dates, transform, reservoir selection" },
  "source": { "manifestId": "...", "tileId": "il-beach-0-0", "fileSha256": "...",
              "subsetSha256": "...", "checksumsVerified": true },
  "coverage": { "activeCells": 2895, "reservoirCells": 100, "noDataCells": 5 },
  "boundary": { "mode": "reservoir", "referenceLevelIgld85": 176,
                "targetLevelIgld85": 176.3, "reservoirLevelIgld85": 176.3,
                "boundaryIn": 0, "boundaryOut": 0 },
  "ledger": { "initialVolume": 0, "currentVolume": 0, "boundaryIn": 0,
              "boundaryOut": 0, "residual": 0 },
  "diagnostics": { "elapsed": 0, "minDepth": 0, "peakSpeed": 0, "wetArea": 0,
                   "lastDt": 0, "lastCfl": 0, "unstable": false },
  "flags": [],
  "limitations": [],
  "states": {
    "bedIgld85": [], "bedLocal": [], "depthMeters": [], "surfaceElevationIgld85": [],
    "velocityEastU": [], "velocityNorthV": [],
    "validMask": [], "activeMask": [], "wetMask": [], "noDataMask": [], "reservoirMask": []
  }
}
```

Array conventions: active cells have numeric bed/depth/surface/velocity (dry
active depth 0, velocity 0, `wetMask=0`); reservoir cells have numeric bed and
prescribed boundary depth/surface, zero velocity, `wetMask=0`,
`reservoirMask=1`; **no-data cells have `null` bed/depth/surface/velocity**,
`validMask=0`, `noDataMask=1`, and are never wet. `validMask` is 1 for active +
reservoir survey cells. No 3D shoreline preview was integrated: the existing
3D renderer was not modified, and future consumption of this snapshot requires
separate review. GPU acceleration remains a separate follow-up.

## Quantitative benchmark evidence

Reproduce with zero dependencies:

```sh
node experiments/measured-hydrodynamics/benchmark.mjs
node --test tests/hydro-terrain.test.cjs
node tests/measured_hydro_lab_browser_audit.mjs
```

Machine-readable output: [`docs/measured-hydro-benchmark.json`](measured-hydro-benchmark.json)
and [`docs/measured-hydro-lab-audit.json`](measured-hydro-lab-audit.json).

### Measured survey results (default `il-beach-0-0`, 20 m)

| Experiment | Result |
| --- | --- |
| Still water, open reservoir, 120 s | 1,704 wet active cells; volume 2,746,323.68 m³; residual `0`; max momentum `7.3e-15`; max surface error `0 m`; min depth 0; isolated below-level pocket depth `0` |
| Still water, closed-domain reference, 120 s | 1,704 wet cells; residual `0`; max momentum `9.1e-15`; `boundaryIn=0`, `boundaryOut=0`; volume equals initial |
| Hypothetical rise 176.0 → 176.3 m at 0.6 m/h, 1800 s | wet cells 1,704 → 1,719 (+15); volume 2,941,307.62 m³; `boundaryIn=194,983.94 m³`, `boundaryOut=0`; residual `4.66e-10 m³`; peak speed 0.0931 m/s; min depth 0; no-data wet cells 0; no roundoff clip/instability |
| Hypothetical fall 176.0 → 175.7 m at 0.6 m/h, 1800 s | wet cells 1,704 → 1,698 (−6); volume 2,553,554.86 m³; `boundaryOut=192,768.82 m³`, `boundaryIn=0`; residual `-1.86e-9 m³`; peak speed 0.1785 m/s; min depth 0; no-data wet cells 0 |

### Comparison with synthetic reference cases (#33) and existing solver (#3)

- **Synthetic reference #33 (same core):** flat still basin residual
  `-3.0e-15 m³`, max momentum `1.27e-15`, min depth 1; standing-wave L2 error
  converges `9.95e-5 → 5.45e-5 → 2.86e-5` (observed orders 0.868, 0.930) at
  32/64/128 cells across. Measured still-water equilibrium and positivity meet
  the same machine-precision mass/rest tolerances; the measured 20 m grid is
  fixed to preserve the source survey, so refinement behavior is demonstrated
  on the synthetic #33 reference rather than by resampling measured data.
- **Existing conservative redistribution solver (#3), matched still-water
  input:** both produce exactly 1,704 wet active terrain cells and volume
  `2,746,323.68 m³` at 176.0 m IGLD85 reference. Under a 176.3 m / 0.6 m/h /
  1800 s rise, the existing solver reaches 2,750,823.68 m³ with 1,704 wet cells
  (its source is capped at reservoir-adjacent boundary cells), while the
  shallow-water prototype transfers water across the offshore reservoir face by
  HLL flux, reaching 2,941,307.62 m³ and 1,719 wet cells. The equations
  (redistribution exchange proxy vs hydrostatic depth-averaged momentum) and
  boundary conditions differ; this is a qualitative connectivity/trend
  comparison, not real-world validation or model equivalence.

## Browser audit, screenshots and performance classification

`tests/measured_hydro_lab_browser_audit.mjs` runs headless Google Chrome with
software ANGLE/SwiftShader and exercises desktop + mobile layouts, verified
file/subset checksum display, no-data/pocket masks, active rise/fall, closed
domain reference, deterministic replay, playback independence, invalid custom
rate rejection, both verified tiles, snapshot contract and controls. Result:
zero page/console errors; software-headless only.

Screenshots (actual headless browser captures, JPEG):
- Desktop initial: [`measured-hydro-desktop-initial.jpg`](measured-hydro-desktop-initial.jpg)
- Desktop active rise: [`measured-hydro-desktop-active.jpg`](measured-hydro-desktop-active.jpg)
- Mobile initial (full page): [`measured-hydro-mobile-initial.jpg`](measured-hydro-mobile-initial.jpg)
- Mobile active rise (full page): [`measured-hydro-mobile-active.jpg`](measured-hydro-mobile-active.jpg)

**Performance and memory bounds:** CPU-first, 3,000 measured cells (bounded core
limit 16,384 cells); reused preallocated numerical arrays; Canvas2D offscreen
grid 60 × 50. In software-headless Chrome the 1800 s rise advance took about
226 ms in the audit run and 251 ms in Node for the benchmark (not a hardware
FPS promise). Mobile layout fits 390 px with no horizontal overflow. Native
desktop/mobile GPU FPS was not tested; no GPU acceleration is implemented.
The browser audit and screenshots are honest software-headless evidence.

## Limitations, unresolved processes and educational scope

- **Historical survey:** 2012 NOAA/USACE NCMP topobathy lidar product metadata
  survey dates (2012/2013 per provenance), accessed 2026-12-29; this is
  historical terrain, not current shoreline or live lake level.
- **Simplified boundaries:** closed landward/no-data walls and a simplified
  offshore reservoir strip; no open-boundary radiation condition, infiltration,
  evaporation, groundwater, structures, dunes dynamics or sediment transport.
  Closed-wall reflections/pooling artifacts are expected and disclosed.
- **Unresolved physics:** hydrostatic depth-averaged equations omit dispersion,
  wave breaking, vertical structure, turbulence closure, impacts, debris,
  atmospheric forcing, Coriolis and infrastructure failure; Manning friction is
  zero in this lab. One-cell 20 m wet/dry fronts are under-resolved sub-cell;
  flags report this explicitly.
- **No calibration / no real-world validation:** comparison with #3 and synthetic
  references checks numerics/connectivity only. This is not a calibrated Lake
  Michigan flood, tsunami, seiche, erosion, navigation or engineering model and
  must not be used for forecasts, engineering or safety decisions.
- **Datum separation:** IGLD85 chart-datum water levels are not global mean sea
  level; no global sea-level-to-lake-level conversion is performed. Hypothetical
  levels are local sandbox offsets.
- **Next steps (separate review):** measured-terrain calibration and sensitivity
  studies, higher-order well-balanced positivity-preserving schemes, real
  boundary/infiltration/friction treatment, independent validation data, 3D
  shoreline consumption of the snapshot contract, and optional GPU acceleration
  only after CPU credibility.
