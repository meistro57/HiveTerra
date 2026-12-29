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
- `HiveTerra/solver.js` — solver (`validate` + `createSimulation`), also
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
```

The Python suite checks the grid contract and JS asset identifiers. The
browser files remain the deployed implementation; the Python `validate` is a
small port of the browser contract for CI-friendly checks.

## Known limitation: solver mass-accounting caveat

The solver currently **does not perfectly conserve water volume** when a
fixed boundary level is held or a source is present. In a headless Node check
(200 steps at a constant target level 5 on the synthetic saddle), the tracked
`sourceAdded`/`sourceRemoved`/`boundaryOut` do not account for the full
change in `totalVolume`. The redistribution within a substep
(`lastInflow == lastOutflow`) is balanced, but the boundary/source fill path
in `applySource` can add water that is not reflected in the reported source
totals.

This is a **prototype accounting discrepancy**, not a data-validity issue, and
does not make the synthetic demo unsafe to view. It is recorded rather than
silently fixed here because the mission is to preserve the existing solver and
document required corrections. Mass conservation including boundary sources is
a tracked open item for the next stage.

## Roadmap (next stage, not yet implemented)

- Lake Michigan regional data import from measured elevation/bathymetry
  (GEBCO, USGS 3DEP, NOAA/UNGS Great Lakes bathymetry), with documented
  datum, resolution, and provenance.
- Globe renderer as a second view (low-resolution GEBCO sphere for
  navigation + selected region extracted into the local solver grid).
- Browser smoke tests and solver mass-conservation corrections.

## License

MIT (see [LICENSE](LICENSE)).
