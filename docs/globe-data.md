# Earth Atlas — GEBCO navigation globe

Mission 004 adds a standalone spherical Earth atlas at `HiveTerra/globe.html`.
The existing `HiveTerra/index.html` remains the default regional simulation,
with a prominent globe link. All browser assets are local static files;
no credentials, external tile calls, third-party JS or build step.

## Data and attribution

The bundled globe uses **GEBCO Compilation Group (2025), GEBCO 2025 Grid**
(DOI [10.5285/37c52e96-24ea-67ce-e063-7086abc05f29](https://doi.org/10.5285/37c52e96-24ea-67ce-e063-7086abc05f29)),
ice-surface elevation edition, as archived by CEDA/BODC. The release is pinned
to the 2025 edition for reproducibility, not silently switched to a later release.
[Official product and terms](https://www.gebco.net/data-products-gridded-bathymetry-data/gebco2025-grid) ·
[CEDA dataset record](https://catalogue.ceda.ac.uk/uuid/05fba4c5b8fe4daea8ff751026daf438/) ·
[OPeNDAP source](https://dap.ceda.ac.uk/thredds/dodsC/bodc/gebco/global/gebco_2025/ice_surface_elevation/netcdf/GEBCO_2025.nc.html).
GEBCO grants free use with attribution and no navigation/safety use;
CEDA's catalog lists Open Government Licence v3 and the required citation.
The data are a compiled model from heterogeneous measured and estimated
terrain/bathymetry, not individual soundings everywhere.

On 2026-12-29 the exact OPeNDAP ASCII constraint
`elevation[60:120:43140][60:120:86340]` retrieved 360 latitude rows ×
720 longitude columns, i.e. 259,200 signed metre values. It selects every
120th source point from the 15-arc-second grid, at 0.5-degree intervals,
south-to-north and west-to-east. It is **point sampling, not a 0.5° average**.
The first sampled centres are −89.7479166667° latitude and −179.7479166667°
longitude. No interpolation, editing or inferred topography is applied
to the stored heights. The sampled range is −10,764 to +6,329 m, not the
full-resolution extrema.

The stored data comprise four 90-row signed little-endian Int16 chunks
(129,600 bytes each), total 518,400 bytes (~506 KiB), plus a JSON manifest
with dimensions, source, attribution, units, sample spacing, per-chunk hashes
and the full SHA-256:
`3b418a7cacfcfa249237d501704ebc2a02a3088507d8ee9d12749785bff5a88d`.
The browser validates chunk paths, lengths, ranges and, when Web Crypto
is available (HTTPS/localhost secure context), the per-chunk SHA-256.
On an insecure LAN origin without Web Crypto, integrity hashes can be checked
with the included tests; structural checks still run.

Reproduce with only standard Python:
```sh
python3 scripts/import_gebco_globe.py --remote --output /tmp/hiveterra-globe
# Or pass --input /path/to/exact-opendap-ascii.txt in place of --remote.
```
The remote command is explicit, bounded to a 4.5 MB response and named
OPeNDAP constraint. It does not request the entire 7 GB NetCDF file.

## Rendering and interaction

Orbit and zoom use an actual orthographic projected sphere with geographic
selection via inverse projection. Pointer drag, pinch, mouse wheel, keyboard
arrows and plus/minus, and centre selection are supported; the user can focus
the only available local region, Illinois Beach. Longitude wraps across the
antimeridian and latitude is capped near poles.

The globe uses a false-colour texture derived from the sampled elevation
values, with stylized relief contrast and a light/shadow term. The WebGL
shader projects the texture onto a sphere; a Canvas2D software renderer
uses equivalent spherical coordinates and the same actual data, capped
at 480 pixels on its longest side. Rendering is event-driven rather than
a continuously running animation. The fallback is visually checked and
tested in Node, but hardware and actual WebGL performance still require
real browser/Pi testing. GPU linear texture interpolation is visual only;
point selection reports the nearest original sampled height, not
interpolated precision. The palette is not a measured land-cover map or
water-extent mask; inland water above sea level can appear as terrain.

The Illinois Beach marker approximates the centre of the regional 20 m
grid (NAD83(2011) UTM E434000 N4697900 transformed horizontally to
approximately 42.43061° N, 87.80236° W). At globe scale the reference
difference is immaterial to navigation, not to elevation calculations.
Select the marker/region card, then open `index.html?terrain=lake`;
the existing local dataset loads independently. Other clicks return
coordinates and coarse samples only; they do not generate a local grid or
pretend to offer fine-resolution coverage. GEBCO's heterogeneous, nominal
mean-sea-level reference is kept separate from the Lake Michigan IGLD85
chart datum. The globe is not a global flood or tsunami simulation.

## Tests and publishing

```sh
node --test tests/*.test.cjs
/usr/bin/python3 -m unittest discover -s tests -v
# Optional Playwright real browser checks (requires Chromium):
python3 tests/browser_smoke.py
python3 tests/globe_browser_smoke.py
```

Serve the existing app directory, `cd HiveTerra && python3 -m http.server 8000`.
If using a Pages workflow, publish the contents of the `HiveTerra/`
directory as the site artifact. The regional page and atlas are relative
links, so serving the repository root with a subpath works too.
No automatic Pages configuration/deployment is changed by this mission.
