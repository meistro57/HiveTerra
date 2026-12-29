# Planetary Observatory Cockpit — Before/After Design Rationale (Mission 016)

## Why the Redesign Was Needed

Previously, opening `HiveTerra/index.html` presented a developer-style form of
12 controls above a blocky top-down 2D grid, with the interactive Earth globe
and Mission 008 cinematic 3D shoreline hidden behind header links. On a
390×844 phone screen, the entire initial viewport was consumed by stacked
dropdowns and sliders with no geographic scene visible at all.

### Before (Baseline)

| Desktop (1440×900) | Phone (390×844) |
| --- | --- |
| ![Before desktop](observatory-audit/before-desktop-1440x900.jpg) | ![Before mobile](observatory-audit/before-mobile-390x844.jpg) |

## Design Direction & Architectural Choices

1. **Visual-first full-viewport Planetary Observatory on `/`**:
   - Reuses Mission 009's zero-dependency `globe-core.js`, `globe-geo.js`, and
     `globe-render.js` directly inside the full-viewport `#observatoryStage`
     (zero competing renderer, and avoids loading the 623 KiB Three.js 3D
     shoreline bundle until the user clicks **Enter 3D shoreline**).
   - Frames North America and the verified **Illinois Beach — Lake Michigan**
     20 m IGLD85 coastal survey immediately with an unmistakable locator
     bracket, live WGS84/UTM coordinate readout, and one-click entry to the
     Mission 008 3D shoreline (`landscape/`) or **Scientific inspection** mode.
2. **Compact, contextual simulation dock + progressive disclosure**:
   - The bottom translucent dock keeps essential simulation controls
     immediately accessible (**Run / Pause**, **Step 1 s**, **Reset**, live
     elapsed time, current boundary level, compact **Target level** slider,
     and hypothetical scenario preset) while leaving ~80%+ of the viewport
     open for geographic observation.
   - Detailed controls (**physical rise rate** separated cleanly from
     **playback speed**, full water-budget ledger, datum/provenance, custom
     JSON import, raw cell inspection, and rendering/quality settings) live in
     the expandable **Scientific instrumentation** drawer (`#inspectorDrawer`).
3. **Deliberate Scientific Inspection mode & backward-compatible deep links**:
   - Clicking **Scientific inspection** (or opening `?mode=inspect` /
     `?terrain=lake` / `?terrain=synthetic`) switches smoothly to the
     full-viewport 2D solver map (`#map`) with smooth wheel/button pan & zoom
     (`1×–6×`), live coordinate/elevation/depth hover readout, clear legend
     pill, and an illustrative directional terrain hillshade overlay
     (`#mapRelief`) computed strictly over valid dry measured cells (never
     smoothing across no-data gaps or altering `#map` pixel contracts or
     solver arrays).
4. **Honest scientific boundaries & low-power fallback**:
   - Hypothetical water-level caveats, separate global MSL vs Lake Michigan
     IGLD85 datums, and NOAA/USACE/GEBCO attribution stay clearly visible.
   - A one-click **Low-power** toggle (and automatic WebGL fallback /
     `?lowpower=1`) switches both the Earth observatory and 2D solver renderer
     to visually considered Canvas2D paths without a blank screen.
   - Respects `prefers-reduced-motion: reduce`, keyboard navigation, and
     touch orbit/zoom with zero horizontal overflow on 390×844 phones.

### After (Mission 016 Planetary Observatory)

| View | Desktop (1440×900) | Phone (390×844) |
| --- | --- | --- |
| **Initial load (Earth Observatory)** | ![After desktop initial](observatory-audit/after-desktop-01-initial.jpg) | ![After mobile initial](observatory-audit/after-mobile-01-initial.jpg) |
| **Region focus (Illinois Beach)** | ![After desktop region](observatory-audit/after-desktop-02-region-focus.jpg) | — |
| **Scientific inspection (running surge)** | ![After desktop inspection](observatory-audit/after-desktop-03-inspection-running.jpg) | ![After mobile inspection](observatory-audit/after-mobile-02-inspection.jpg) |
| **Progressive disclosure drawer** | ![After desktop drawer](observatory-audit/after-desktop-04-inspection-drawer.jpg) | — |
| **Low-power Canvas2D fallback** | ![After desktop lowpower](observatory-audit/after-desktop-05-lowpower.jpg) | ![After mobile lowpower](observatory-audit/after-mobile-03-lowpower.jpg) |

## Verification & Timing Disclosure

- **Water-ledger equality**: `tests/observatory.test.cjs` verifies bit-for-bit
  identical `elapsed`, `level`, `targetLevel`, `totalVolume`, `initialVolume`,
  `sourceAdded`, `sourceRemoved`, `boundaryOut`, and `residual` between the
  cockpit UI and direct `HiveTerraSolver` execution on the exact Storm Surge
  scenario.
- **Browser & route audit**: `node tests/observatory_browser_audit.mjs` runs
  real Chromium at `1440×900` and `390×844` verifying zero console/page errors,
  zero horizontal overflow, HTTP 200 across all relative routes (`landscape/`,
  `globe.html`, `regions.html`, `ocean-lab/`), no premature 3D bundle download
  on `/`, running scenario integration, cell inspection, reduced-motion instant
  snap, touch orbit drag, and low-power Canvas2D fallback.
- **Hardware GPU disclaimer**: Headless Chromium audits run on software
  SwiftShader WebGL (`ANGLE Vulkan SwiftShader`), which verifies layout,
  routing, shader compilation, and functional correctness — **not real
  hardware GPU frame rates**. Native GPU FPS on desktop, phones, and
  Raspberry Pi should be measured separately on target devices.
