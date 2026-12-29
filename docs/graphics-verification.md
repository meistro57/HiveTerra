# Graphics Verification, Performance & Build Gates (Mission 013)

HiveTerra ships four distinct visual surfaces over a single immutable terrain and conservative water-ledger core:

1. **2D Regional Scientific Inspection** (`HiveTerra/index.html?mode=inspect`) — WebGPU / WebGL2 / CPU Canvas2D water shading (`water-render.js`) + valid-only NW hillshade.
2. **Earth Atlas Globe** (`HiveTerra/globe.html` & root Planetary Observatory) — WebGL raycast sphere with progressive GEBCO 2025 band streaming and capped 480 px Canvas2D fallback.
3. **Spectral Offshore Lab** (`HiveTerra/ocean-lab/index.html`) — experimental WebGPU spectral FFT ocean (`luma.gl`), requiring real WebGPU with explicit unsupported-GPU disclosure (never silently masquerading as GPU success).
4. **3D Measured Shoreline Observatory** (`HiveTerra/landscape/index.html`) — Three.js WebGL2 measured cutaway with `pocket`, `balanced`, `ultra`, and `cinematic` tiers plus Canvas2D fallback.

> **Tracking note for Issues #3, #12, and #14:** This verification harness provides the repeatable local/CI gates, build-lock checks, context-loss checks, and receipt format needed to validate real hardware. **Issues #3, #12, and #14 are NOT closed automatically** — real-hardware owner receipts from physical devices remain required before claiming native GPU performance or closing hardware sign-off items.

---

## Local & CI Commands

All verification commands are dependency-free (Node stdlib + Python stdlib + optional local Chromium) and use **zero external paid services**.

```sh
# 1. Core CPU, solver, tile, format & graphics-verification unit tests
node --test tests/*.test.cjs
/usr/bin/python3 -m unittest discover -s tests -v
(cd experiments/landscape && npm test)
(cd experiments/ocean-lab && npm test)

# 2. CPU-only build-lock & water-ledger invariance gate (works without Chromium)
node scripts/verify_graphics.mjs --skip-browser

# 3. Full cross-view Chromium visual regression, context-loss & benchmark gate
node scripts/verify_graphics.mjs \
  --rebuild-check \
  --device-label "<Your Device Name>" \
  --out-report docs/verification/reports/<device-slug>.json

# Optional: refresh golden screenshots under docs/verification/golden/
node scripts/verify_graphics.mjs --save-shots --device-label "<Your Device Name>"
```

CI runs steps 1, 2, and a clearly labeled `software-headless` Chromium smoke job in [`.github/workflows/verification-gates.yml`](../.github/workflows/verification-gates.yml).

---

## Execution Mode Classification & Anti-Masquerade Contract

Every view is classified into one of four explicit modes by `classifyExecutionMode()` in [`scripts/verify_graphics_lib.mjs`](../scripts/verify_graphics_lib.mjs):

| Mode | Meaning |
|---|---|
| `native-gpu` | WebGPU / WebGL2 / WebGL running on a verified hardware GPU renderer string (e.g. NVIDIA RTX, Apple GPU, Intel, AMD, Raspberry Pi VideoCore V3D). |
| `software` | WebGPU / WebGL2 / WebGL running on a software rasterizer (`SwiftShader`, `llvmpipe`, `softpipe`, `Microsoft Basic Render Driver`, `WARP`, or unknown/empty renderer). Correctness & visual regression only — **never** reported as hardware GPU FPS. |
| `unsupported-gpu` | GPU API unavailable or adapter rejected with no active renderer (e.g., `ocean-lab` without WebGPU). Must surface an explicit failure UI and never report `data-backend="webgpu"`. |
| `fallback` | Intentional or post-context-loss CPU Canvas2D renderer. Must explicitly disclose fallback state in backend metadata and status text. |

`assertNoSilentFallback()` fails the gate if:
- a software rasterizer is labeled `native-gpu`,
- a `fallback` or `unsupported-gpu` view claims GPU success, or
- a view still reports `webgl`/`webgl2`/`webgpu` or omits fallback disclosure after a `webglcontextlost` event.

---

## Build-Lock & Water-Ledger Invariance Gates

1. **Build-lock verification (`verifyBuildLocks`)**:
   - Verifies `experiments/landscape/package.json` + `package-lock.json` and `experiments/ocean-lab/package.json` + `package-lock.json` have `lockfileVersion >= 2`, strictly pinned dependency versions (no `^`, `~`, `*`, `latest`), matching locked versions, and valid SHA-256/384/512 `integrity` hashes.
   - Verifies committed bundles (`HiveTerra/landscape/landscape.bundle.js`, `HiveTerra/ocean-lab/ocean.bundle.js`) exist, are non-empty, and records SHA-256 digests. With `--rebuild-check`, rebuilds any experiment whose `node_modules` is present and asserts byte-identical output against the committed bundle (without dirtying the working tree).
   - Confirms all five HTML entrypoints (`index.html`, `globe.html`, `regions.html`, `landscape/index.html`, `ocean-lab/index.html`) have zero external HTTP(S) CDN script/stylesheet/asset URLs and all four immutable data manifests exist.
2. **Water-ledger invariance (`verifyWaterLedgerInvariance`)**:
   - Runs the actual measured Lake Michigan grid (`HiveTerra/data/lake-michigan-illinois-beach.json`) with `solver.js`, `terrain.js`, and `water-render.js` across `high`, `balanced`, `performance`, and `auto` profiles on both hypothetical Storm Surge (+0.5 m) and Ice-Melt (+0.8 m) scenarios at equal integrated model time (`468.86 s`).
   - Asserts **bit-for-bit identical** `totalVolume`, `initialVolume`, `sourceAdded`, `sourceRemoved`, `boundaryOut`, `level`, `elapsed`, and residual within `1e-6 + 1e-12 * accounted`.
   - The 3D shoreline browser audit independently verifies identical water ledgers across `pocket`, `balanced`, and `ultra` tiers.

---

## Representative Golden Visuals & Hardware-Independent Pixel Contracts

Instead of brittle GPU-driver-specific exact image hashes, `evaluatePixelStats()` checks non-blank coverage (`nonZeroRatio`), luminance range (`meanL`), contrast/variance (`stdL`), and distinct color buckets across desktop (`1440×900`), resized (`1024×768`), portrait phone (`390×844`, `0 px` horizontal overflow), and post-context-loss captures.

| View | Golden capture (software-headless reference) | Key contract |
|---|---|---|
| 2D Regional (`?mode=inspect`) | ![2D Regional](verification/golden/01-regional-2d-desktop.jpg) | `nonZeroRatio >= 0.7`, `stdL >= 10`, `distinctBuckets >= 6`, context-loss → `cpu` non-blank |
| Earth Globe (`globe.html`) | ![Earth Globe](verification/golden/02-globe-desktop.jpg) | `nonZeroRatio >= 0.9`, `stdL >= 12`, `distinctBuckets >= 6`, context-loss → `canvas2d` non-blank |
| Spectral Offshore (`ocean-lab/`) | ![Ocean Lab](verification/golden/03-ocean-lab-desktop.jpg) | When WebGPU active: `nonZeroRatio >= 0.7`, `stdL >= 8`; when unsupported: `#failure` visible, `data-backend !== webgpu` |
| 3D Shoreline (`landscape/`) | ![3D Shoreline](verification/golden/04-shoreline-3d-desktop.jpg) | `nonZeroRatio >= 0.9`, `stdL >= 12`, `distinctBuckets >= 8`, ledger invariant across tiers, context-loss → `canvas2d-fallback` non-blank |

---

## Honest Device Benchmark Reports

Each tested device must save its own separate receipt under `docs/verification/reports/` without overwriting other devices or claiming unrun hardware checks.

### 1. Tested: WSL2 Linux Headless Chromium — Software Rasterizer (`software` / `unsupported-gpu`)

- **Receipt:** [`docs/verification/reports/wsl2-swiftshader-software.json`](verification/reports/wsl2-swiftshader-software.json)
- **Classification:** `software-headless` (**SwiftShader Vulkan** — correctness, layout, fallback, and regression only; **NOT** native hardware GPU FPS).
- **Build-lock gate:** PASS (`landscape` bundle `638,075 B` verified **byte-identical** on rebuild; `ocean-lab` lockfile & bundle `308,670 B` verified, rebuild skipped without `node_modules`).
- **Water-ledger gate:** PASS (`initialVolume = 2,746,323.68 m³`, `sourceAdded = 1,172.15 m³`, `residual = -9.31e-10 m³`, bit-for-bit identical across `high`, `balanced`, `performance`, `auto`).

| View | Mode | Backend | Init (ms) | Internal Canvas | Browser FPS (p50 / p95 / p99 ms) | Context Loss → Recovery | Portrait Overflow |
|---|---|---|---:|---|---|---|---:|
| 2D Regional | `software` | `webgl2` | 353 | `718×598` | 60.0 (16.7 / 16.8 / 16.8 ms) | `webgl2` → `cpu` (disclosed, non-blank) | `0 px` |
| Earth Globe | `software` | `webgl` | 464 | `966×558` | 60.0 (16.7 / 16.7 / 16.7 ms) | `webgl` → `canvas2d` (disclosed, non-blank) | `0 px` |
| Spectral Offshore | `unsupported-gpu` | `unavailable` | 557 | `300×150` | n/a (WebGPU adapter unavailable) | Explicit failure banner, no masquerade | `0 px` |
| 3D Shoreline (`balanced`) | `software` | `webgl2` | 576 | `1425×567` (8 calls, 11,608 tris) | 48.0 (16.7 / 33.4 / 33.4 ms) | `webgl2` → `canvas2d-fallback` (disclosed, non-blank) | `0 px` |

---

## Real-Hardware Operator Checklist & Owner Receipts

> **Do NOT check off or fabricate any device below until the command is physically executed on that hardware and its JSON receipt is committed under `docs/verification/reports/`.**

| Target Device | Status | Receipt Path | Tracks Issues |
|---|---|---|---|
| **NVIDIA RTX A5000 work PC** | `PENDING OWNER RECEIPT (not run)` | `docs/verification/reports/a5000-work-pc.json` | #3, #12, #14 |
| **NVIDIA RTX 3050 laptop** | `PENDING OWNER RECEIPT (not run)` | `docs/verification/reports/rtx3050-laptop.json` | #3, #12, #14 |
| **Mobile phone (real iOS / Android)** | `PENDING OWNER RECEIPT (not run)` | `docs/verification/reports/mobile-device.json` | #3, #12, #14 |
| **Raspberry Pi (Chromium / VideoCore)** | `PENDING OWNER RECEIPT (not run)` | `docs/verification/reports/raspberry-pi.json` | #3, #14 |

### Operator Procedure per Hardware Target

1. **A5000 work PC & RTX 3050 laptop (desktop native GPU)**
   - Ensure hardware GPU acceleration is enabled in Chrome/Edge (`chrome://gpu` reports hardware WebGL2 & WebGPU).
   - Run the automated native-GPU benchmark directly (which omits software SwiftShader flags):
     ```sh
     node scripts/verify_graphics.mjs --native-gpu --rebuild-check \
       --device-label "NVIDIA RTX A5000 work PC" \
       --out-report docs/verification/reports/a5000-work-pc.json
     ```
     (or swap `--device-label` and `--out-report` for `rtx3050-laptop.json`). Also spot-check interactively via `cd HiveTerra && python3 -m http.server 8000`.
   - Verify all 4 views:
     - [ ] `index.html?mode=inspect`: WebGPU or WebGL2 active (`native-gpu`), Storm Surge runs smoothly, quality switch preserves identical water ledger, `webglcontextlost` falls back to explicit CPU notice.
     - [ ] `globe.html`: WebGL active (`native-gpu`), 4/4 bands stream, smooth orbit/zoom, handoff to `landscape/` and return preserve coordinates.
     - [ ] `ocean-lab/`: WebGPU active (`native-gpu`) across `balanced` (128²) and `ultra`/`cinematic` (256²); record real browser FPS, p95 frame time, and GPU memory/stability over 60 s.
     - [ ] `landscape/`: WebGL2 active (`native-gpu`) across `pocket`, `balanced`, `ultra`, and `cinematic`; verify draw calls, reflection/post RTs, day/night presets, and identical water ledger across tiers.
   - Save JSON receipt (`--out-report docs/verification/reports/<device>.json`) and attach owner sign-off (OS, browser version, driver version, power state on laptop: AC vs battery).

2. **Mobile phone (real iOS Safari / Android Chrome)**
   - Serve from LAN host (`python3 -m http.server 8000 --bind 0.0.0.0`) and open on device over local network.
   - Verify portrait and landscape orientation with `0 px` horizontal overflow on `/`, `/globe.html`, `/landscape/`, and `/ocean-lab/`.
   - Confirm auto quality selects `performance` (2D regional) / `pocket` (3D shoreline & ocean-lab).
   - Confirm touch drag/pinch orbit works without page-scroll fighting, and WebGPU-unsupported mobile browsers show the explicit `ocean-lab` failure banner rather than a blank screen.
   - Record device model, OS/browser version, observed FPS/responsiveness, and thermal stability over 2 minutes into `docs/verification/reports/mobile-device.json`.

3. **Raspberry Pi (Chromium on Pi 4 / Pi 5)**
   - Open `index.html?mode=inspect`, `globe.html`, `landscape/`, and `ocean-lab/` in Chromium on the Pi.
   - Confirm auto quality selects `performance` / `pocket` (or explicit `Low-power` Canvas2D toggle produces clean, responsive non-blank frames).
   - Confirm `ocean-lab/` discloses unsupported WebGPU cleanly if Vulkan/WebGPU is unavailable on the Pi driver stack (no crash, no silent GPU claim).
   - Record Pi model, OS, Mesa/V3D driver version, Chromium version, active backend per view, and observed frame times into `docs/verification/reports/raspberry-pi.json`.
