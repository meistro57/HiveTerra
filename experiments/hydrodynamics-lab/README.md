# Hydrodynamics Laboratory experiment

Standalone CPU-first research prototype for Mission 018 / issue #9: explicit
2D shallow-water mass and momentum, wetting/drying, well-balanced hydrostatic
reconstruction + HLL finite volume, bounded CFL substeps and synthetic
educational tanks. The production solver, measured terrain, cockpit and routes
are not modified or replaced (an optional lab link is added in the regional nav).

## Run

```sh
cd HiveTerra && python3 -m http.server 8000
# open http://localhost:8000/hydro-lab/
node experiments/hydrodynamics-lab/benchmark.mjs
node --test tests/hydro-core.test.cjs
node tests/hydro_lab_browser_audit.mjs
```

See [method, references, benchmark tables, screenshots and limitations](../../docs/hydrodynamics-lab.md)
and machine-readable evidence in
[`docs/hydro-benchmark.json`](../../docs/hydro-benchmark.json) and
[`docs/hydro-lab-audit.json`](../../docs/hydro-lab-audit.json).

Synthetic educational tanks only — not a flood, tsunami, impact-wave or Lake
Michigan forecast. No real impact source, infrastructure failure or damage
prediction is modelled.
