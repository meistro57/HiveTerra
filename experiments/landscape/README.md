# Shoreline Observatory — measured regional 3D view

Launch `HiveTerra/landscape/` from the regional map or Earth atlas. This
independent view uses exactly the checked-in historical NOAA/USACE 20 m
Lake Michigan raster and the existing conservative regional solver. It
does not share the other page's transient run state or alter its solver,
source data or renderer.

## What is rendered

The 3D terrain connects cell-center samples with triangles, omitting
triangles touching no-data. Outer cutaway walls and a display base mark
the survey footprint; the base is not terrain. The altitude origin is
176 m IGLD85 chart low-water datum. The elevation-based color palette and
procedural texture are not measured land-cover or aerial imagery.
Vertical exaggeration is visibly labeled and can be reset to true scale.

Water is built only for valid wet solver cells and wet prescribed reservoir
cells, at the individual free-surface elevation (bed + depth; reservoir
surface = boundary level). A 0.025 m display-only offset avoids coplanar
z-fighting; smooth terrain interpolation and piecewise-flat cell water
surface can produce small stepped shoreline artifacts. A visual ripple,
Fresnel, specular and shoreline-foam shader never changes numerical state.
No-data and exterior boundaries do not create artificial foam. The bathymetry
button hides the water mesh without changing the water budget.

"Run" integrates the existing model with the target, rise/fall rate and
time multiplier. "Initialize target" is distinct: it resets to a hypothetical
connected-water state at the selected boundary without simulating a transition.
"Reset datum" returns to 176 m. This is not a current observed lake level,
hydrodynamic wave solver, engineering model or a validated flood forecast.

Three.js 0.188.0 is pinned. The built bundle and license are shipped locally
(no asset CDN or runtime install). WebGL2 is required for this view; the
existing regional map continues to have WebGPU/WebGL2/CPU paths. Pocket,
Balanced and Cinematic cap pixels; reduced-motion freezes decorative ripple
time. Render settings have no effect on numerical integration.

## Build and test

From repository root:
```sh
cd experiments/landscape
npm ci
npm test
npm run build
cd ../..
python3 -m http.server 8000
```
Open http://localhost:8000/HiveTerra/landscape/ .

Node tests read the actual tracked solver, terrain parser and measured
grid; they check geometry, masking, exact free-surface heights, water
ledger immutability, scenario reset, and pixel budgets. Chromium/SwiftShader
browser checks were run on desktop and a phone-sized viewport: actual rendered
canvas, level initialization, wet-cell change, lakebed toggle, reset and
no horizontal overflow or console errors. Real hardware FPS and touch
performance remain unverified.

Sources: `docs/lake-michigan-data.md`, NOAA InPort 64447 and
the original measured dataset provenance. No external visual assets were used.
