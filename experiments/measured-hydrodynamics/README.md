# Measured-Terrain Hydrodynamics experiment

Isolated Mission 019 research prototype coupling the verified historical
Illinois Beach 20 m survey tiles to the Mission 018 CPU shallow-water core.
The production solver, data, renderer and cockpit are untouched (optional nav
link only). Synthetic/hypothetical educational demonstration only — not a
forecast, flood-hazard, engineering or safety tool.

## Run

```sh
cd HiveTerra && python3 -m http.server 8000
# open http://localhost:8000/measured-hydro-lab/
node experiments/measured-hydrodynamics/benchmark.mjs
node --test tests/hydro-terrain.test.cjs
node tests/measured_hydro_lab_browser_audit.mjs
```

See [adapter/checksums, local vertical mapping, boundary ledger, snapshot
contract, benchmark tables, screenshots and limitations](../../docs/measured-hydrodynamics.md)
and machine-readable evidence in
[`docs/measured-hydro-benchmark.json`](../../docs/measured-hydro-benchmark.json) and
[`docs/measured-hydro-lab-audit.json`](../../docs/measured-hydro-lab-audit.json).
