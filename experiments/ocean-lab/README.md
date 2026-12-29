# Offshore Observatory — spectral ocean experiment

A parallel research prototype for HiveTerra (#12), independent from the numerical
regional flood solver and the existing Earth atlas. Open
`HiveTerra/ocean-lab/index.html` on a secure origin (HTTPS or localhost).

The ocean field is computed by the actual published `@luma.gl/graph@10.0.0`
`SpectralOceanSimulation` class. The original HiveTerra WGSL presentation
consumes its displacement and normal/foam buffers directly on the GPU, in the
same command encoder. A separate camera, mesh, procedural sky, reflection,
Fresnel, sun glints, whitecaps and filmic SDR tone mapping provide visual context.
No per-frame CPU pixel or wave readback is used in normal viewing.

## Run and rebuild

From repository root:

```sh
cd experiments/ocean-lab
npm ci
npm test
npm run build
cd ../..
python3 -m http.server 8080
```

Open http://localhost:8080/HiveTerra/ocean-lab/ . The checked-in build is a
self-contained JS bundle; Pages can serve it without Node or a CDN. License
notices are shipped next to the bundle. Only regenerate the bundle with the
lockfile and build command above.

Drag or use arrow keys to look around; scroll or use + / - to change camera
height. Pause, reset time and reset the camera independently. Wind changes
recreate the seeded spectral field. Quality choices independently select a
bounded FFT grid, mesh density and display resolution. A single submitted frame
is awaited before another is encoded. The displayed FPS is browser frame
throughput, not an isolated hardware GPU timestamp. Reduced-motion starts
paused. Browser visibility stops animation submissions; page exit frees GPU
resources. A missing or lost WebGPU device shows a link to existing HiveTerra
views (not a simulated fake success).

### Verification

The CPU tests exercise mesh indexing, camera basis, resolution budgets and
playback. The shader is checked with WebGPU compilation information before
pipeline creation. Optional `?verify=1` launches a paused diagnostic that
renders into an offscreen GPU texture, copies a single frame into Canvas2D, and
marks successful completion with `data-verified="true"`. User changes can
trigger another snapshot. The ordinary app has no readback. This mode is useful
for WebGPU-capable headless environments where canvas presentation is unavailable.

A local headless Chromium/SwiftShader run rendered a 64² spectral field offscreen
and the resulting pixels were visually inspected. The ordinary onscreen
swapchain failed in that software driver (SharedImageBackingFactory error);
physical GPU, mobile and Raspberry Pi presentation/performance remain to be
tested. Do not treat this as a hardware performance benchmark.

### Scientific boundaries

Luma.gl implements a periodic deep-water Phillips spectrum and inverse FFT;
the whitecaps come from the wave displacement's compression. This is not
observed ocean data or a calibrated lake, shoreline, tsunami, water-rise or
flood model. It does not alter the GEBCO or regional terrain, regional flow
state or mass conservation. No WebGL fallback for this spectral primitive is
claimed; the existing regional/atlas views stay independent. The presentation
uses tone-mapped SDR rather than claiming HDR display support.

References: [SpectralOceanSimulation](https://luma.gl/docs/packages/graph/gpu-simulation/spectral-ocean-simulation),
[Tempest Ocean](https://luma.gl/examples/showcase/tempest-ocean) (technical
reference only; no showcase UI, imagery or audio copied).
