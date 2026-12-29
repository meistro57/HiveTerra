# HiveTerra

A science-grounded, interactive water-level and surface-flow visualizer. This
repository currently holds the **regional prototype** imported for
[issue #1](https://github.com/meistro57/HiveTerra/issues/1): a local,
browser-based synthetic-terrain solver that demonstrates the simulation and
UI. **It is not a validated flood forecast** and does not yet use measured
Earth data.

## Status: prototype / synthetic only

Everything in `HiveTerra/data/synthetic-saddle.json` is **synthetic test
terrain** (`verticalDatum: "synthetic local datum"`, `note` marks it
"NOT Earth data"). Earth terrain is treated as immutable and is never edited
by the solver. No measured elevation or bathymetry is bundled.

## Layout

- `HiveTerra/index.html` — UI and controls
- `HiveTerra/app.css` — styling
- `HiveTerra/app.js` — rendering, controls, terrain import, run loop
- `HiveTerra/solver.js` — illustrative conservative four-neighbour exchange solver (`validate` + `createSimulation`), also
  loadable from Node for headless checks
- `HiveTerra/data/synthetic-saddle.json` — synthetic demo terrain
  (format `hiveterra-grid-v1`)
- `tests/test_hiveterra.py` — stdlib-only Python checks of the grid format
  and the JS asset identifiers

## Run the demo

Open through a local static server (the app fetches the demo terrain, so a
bare `file://` load will not work):

```sh
cd HiveTerra
python3 -m http.server 8000
# open http://localhost:8000
```

The page labels itself "Synthetic solver test bench. Not Earth data. Not a
validated flood forecast. No terrain editing."

### Controls

- **Mode** — ocean (open boundary source) or lake (source cells marked 0)
- **Target boundary level** (m), **rise rate** (m/h), **playback speed**
- **Run / Step / Reset**
- **View** — water depth or flow speed
- **Terrain import** — load a `hiveterra-grid-v1` JSON file

## Test

```sh
python3 -m unittest discover -s tests -v
node --test tests/*.test.cjs
# Optional real browser: pip install playwright; install Chromium separately
# or set CHROMIUM_BIN to your existing executable.
python3 tests/browser_smoke.py
```

Python checks the synthetic grid and asset contract. Node tests the actual
JS solver (including water accounting, barrier/overflow, bounds, source
masks and simulation time) and a DOM-stub browser-glue integration check.
The optional Playwright smoke uses a local server and real Chromium,
including a mobile viewport, boot, controls and uploaded masked terrain.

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
falling levels; lake zero-mask cells are excluded from simulated volume
and their bed acts as a sill. Ocean mode prescribes the domain edge,
including cells adjoining the zero mask. The v1 mask does **not**
distinguish no-data holes from water reservoirs; do not use it for
that until the measured-data format defines the distinction. The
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
- [Mission 003 — Lake Michigan measured terrain (#5)](https://github.com/meistro57/HiveTerra/issues/5): actual USGS/NOAA/GEBCO data, vertical datum transformations, documented resolution/provenance, no-data handling.
- [Mission 004 — Earth globe navigation (#6)](https://github.com/meistro57/HiveTerra/issues/6): low-resolution attributed globe and selected regional solver grid.
- [Mission 005 — cinematic water rendering (#3)](https://github.com/meistro57/HiveTerra/issues/3): GPU-driven visually realistic water and carefully labelled scenario controls.

Measured data, globe and GPU renderer are not implemented here.

## License

MIT (see [LICENSE](LICENSE)).
