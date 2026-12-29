# Continuous Globe-to-Region Atlas & Progressive Geospatial Navigation (Mission 009)

## 1. Compatibility & Evidence Report: deck.gl / math.gl vs Native Zero-Dependency Atlas

Issue #18 asks us to investigate `deck.gl` / `math.gl` or other geospatial
rendering approaches with the bundled GEBCO 2025 dataset (`259,200` signed
Int16 point samples) and independently verified regional bounds
(`Illinois Beach`, `EPSG:6345` UTM Zone 16N), comparing them against our
existing offline globe before making any dependency migration.

### Comparative Evaluation

| Criterion | `deck.gl` (`_GlobeView`) + `math.gl` + `luma.gl` | HiveTerra Native (`globe-core.js` + `globe-geo.js` + `globe-render.js`) |
| --- | --- | --- |
| **Bundle & dependency footprint** | ~1.6–2.4 MB minified across `@deck.gl/core`, `@deck.gl/geo-layers`, `@luma.gl/core`, `@math.gl/core`, `@math.gl/geospatial`; requires npm/bundler build step | **< 26 KiB** unminified ES5 JS (`globe-core.js`, `globe-geo.js`, `globe-render.js`, `globe.js`); **zero** runtime or build dependencies |
| **Offline & zero-CDN guarantee** | Requires careful local bundling & license bundling; default examples assume external basemap tiles | 100% static offline files, zero external tile calls or proprietary imagery |
| **GPU & low-power fallback parity** | Requires WebGL2 / WebGPU; **no Canvas2D fallback** for WebGL-less devices, context loss, or constrained Raspberry Pi/phone GPUs | Independent **WebGL (low-power)** fast path + automatic & user-selectable **capped Canvas2D fallback** (max 480 px) |
| **GEBCO `.i16` chunk streaming** | Requires custom binary loader + custom bitmap/tile layer adapter around `_GlobeView` (which remains marked experimental) | Direct native visible-latitude-band chunk streamer (`createChunkStreamer`) with per-chunk byte-length & SHA-256 verification and bounded LRU cache (`506 KiB` cap) |
| **Horizontal transforms & local precision** | `math.gl` provides ECEF/ENU helpers, but UTM Zone 16N (`EPSG:6345`) still needs proj/Transverse Mercator code | Native 4th-order Krüger Transverse Mercator (`latLonToUTM` / `utmToLatLon`) verified to `< 1 mm` against Illinois Beach UTM corners, plus double-precision ECEF → local ENU floating-origin offsets |
| **Existing contract & test compatibility** | Would break or require rewriting `tests/globe.test.cjs`, `tests/globe-app.test.cjs` and Node `vm` DOM-stub tests | Preserves **100%** of existing `HiveTerraGlobe`, `HiveTerraGlobeRender`, DOM ID, and fallback contracts |

### Decision

**Do not migrate `HiveTerra/globe.html` to `deck.gl` / `math.gl`.** The
evidence shows that adopting `deck.gl` would introduce a heavy multi-package
build dependency, rely on an experimental `_GlobeView`, and drop our
WebGL1/Canvas2D low-power fallback without improving datum safety or GEBCO
binary streaming. Instead, Mission 009 extends the dependency-free atlas with:

1. **`HiveTerra/globe-geo.js`** (`HiveTerraGlobeGeo` UMD module): exact
   4th-order Krüger WGS84/GRS80 ↔ UTM forward/inverse projection, ECEF → local
   floating-origin ENU offsets, verified registered-region footprints, visible
   latitude-band progressive chunk streaming with bounded cache & concurrency,
   LOD honesty labels, independent GPU capability probing, and deterministic
   globe ↔ 3D shoreline URL handoff serialization.
2. **Progressive texture upload** (`updateTexture` + `dispose`) in
   `HiveTerra/globe-render.js` for both WebGL and Canvas2D paths.
3. **Seamless geographic camera transition & round-trip** between
   `HiveTerra/globe.html` and `HiveTerra/landscape/`.

## 2. Geodesy, Vertical Datum Separation & Local-Origin Strategy

- **Global GEBCO 2025 dataset**: Horizontal `WGS84`, vertical reference
  `assumed mean sea level (heterogeneous compiled bathymetry/topography)`,
  `0.5°` point samples (~55 km at the equator).
- **Illinois Beach registered survey**: Horizontal `EPSG:6345`
  (`NAD83(2011) / UTM zone 16N`, GRS80 ellipsoid), bounds
  `[433400, 4697400, 434600, 4698400]` m (`1.2 × 1.0 km`, `20 m` cells),
  vertical datum `EPSG:5609` (`IGLD85` metres, `176.0 m` chart low-water datum).
- **Verified corner coordinates** (Krüger 4th-order inverse UTM Zone 16N):
  - SW `(433400, 4697400)` → `42.4260565° N, 87.8095972° W`
  - SE `(434600, 4697400)` → `42.4261586° N, 87.7950113° W`
  - NE `(434600, 4698400)` → `42.4351637° N, 87.7951251° W`
  - NW `(433400, 4698400)` → `42.4350616° N, 87.8097131° W`
  - Center `(434000, 4697900)` → `42.4306103° N, 87.8023617° W`
- **Vertical datum rule**: Global GEBCO elevations and local IGLD85 elevations
  are **never** mixed, subtracted, or blended. Both UIs display their vertical
  reference explicitly (`WGS84 / assumed MSL` vs `EPSG:5609 IGLD85`), and the
  handoff banner announces the datum switch during transition.
- **Local-origin precision strategy**: Global coordinates stay in `Float64`
  (lat/lon and ECEF metres). Local 3D survey geometry in `HiveTerra/landscape/`
  uses small metric offsets relative to the registered region's local UTM
  center `(434000, 4697900)` (`[-600..+600, -500..+500]` m), avoiding the
  `~0.5 m` `Float32` quantization jitter that occurs at Earth-radius ECEF
  magnitudes (`~6.37 × 10⁶ m`). `localOriginOffset()` provides double-precision
  ECEF → ENU metres relative to any registered region anchor for future
  multi-region tiles (Mission 007).

## 3. Progressive Visible-LOD Streaming & Honest No-Coverage State

- `visibleLatBounds()` computes the latitude interval visible in the current
  orthographic viewport and maps it to intersecting GEBCO chunk indices
  (`visibleChunkIndices()`, ordered nearest to camera center first).
- `createChunkStreamer()` fetches only visible chunks within explicit bounds:
  - `maxConcurrent: 2` concurrent chunk fetches;
  - `maxCacheBytes: 518400` (`506 KiB`, full 4-chunk GEBCO ceiling; LRU
    eviction triggers automatically if tighter caps or future Mission 007
    regional tiles are registered);
  - Per-chunk byte-length validation and Web Crypto SHA-256 verification.
- Unloaded latitude bands render an explicit dark-slate hatched placeholder
  until streamed. Outside registered survey footprints, the atlas explicitly
  reports **"No local coverage"** alongside the distance to the nearest
  registered survey and never synthesizes fake global high-resolution terrain.

## 4. Deterministic Globe ↔ Illinois Beach Round-Trip

1. **Globe → 3D Shoreline**: Clicking **Fly to 3D shoreline survey** on
   `HiveTerra/globe.html` runs a shortest-arc cubic-eased geographic fly-in to
   Illinois Beach (`42.43061° N, 87.80236° W`) with its verified coverage
   boundary framed and datum transition banner visible, then navigates to:
   `landscape/?from=globe&region=lake&lat=42.430610&lon=-87.802362&returnLat=...&returnLon=...&returnZoom=...&entry=orbit-flyin`
   (snapping immediately under `prefers-reduced-motion: reduce`).
2. **3D Shoreline Arrival & Return**: `HiveTerra/landscape/` detects
   `from=globe&entry=orbit-flyin`, performs a smooth orbital descent from plan
   view to the hero 3D diorama (or snaps immediately under reduced motion), and
   wires **← Earth atlas** to:
   `../globe.html?return=lake&from=landscape&lat=...&lon=...&zoom=...`
3. **Globe Return**: `HiveTerra/globe.html` recognizes `?return=lake&from=landscape`,
   immediately frames and selects Illinois Beach with its coverage boundary
   highlighted, and eases out smoothly to regional orbit (`3.5×`).

## 5. Verification Commands

```sh
node --test tests/*.test.cjs
/usr/bin/python3 -m unittest discover -s tests -v
cd experiments/landscape && npm test && cd ../..
node tests/atlas_navigation_audit.mjs
```

`tests/atlas_navigation_audit.mjs` runs real Chromium desktop (`1440×900`) and
touch/phone (`390×844`) checks verifying progressive streaming, coordinate
readout, no-coverage state, low-power Canvas2D fallback switching, and a full
live **globe → Illinois Beach 3D shoreline → globe** round-trip with zero
console or page errors.
