'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const REPO_ROOT = path.resolve(__dirname, '..');
const LIB_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts/verify_graphics_lib.mjs')).href;
const WaterRender = require('../HiveTerra/water-render.js');
const GlobeRender = require('../HiveTerra/globe-render.js');
const GlobeCore = require('../HiveTerra/globe-core.js');

async function loadLib() {
  return import(LIB_URL);
}

test('classifyExecutionMode distinguishes native GPU, software, unsupported GPU and fallback', async () => {
  const { classifyExecutionMode } = await loadLib();

  // Native hardware GPUs (A5000, RTX 3050, Apple, Intel, Raspberry Pi VideoCore)
  assert.equal(classifyExecutionMode({ backend: 'webgl2', rendererString: 'ANGLE (NVIDIA, NVIDIA RTX A5000 Direct3D11 vs_5_0 ps_5_0)' }), 'native-gpu');
  assert.equal(classifyExecutionMode({ backend: 'webgpu', rendererString: 'NVIDIA GeForce RTX 3050 Laptop GPU' }), 'native-gpu');
  assert.equal(classifyExecutionMode({ backend: 'webgl', rendererString: 'V3D 7.1 (Raspberry Pi 5)' }), 'native-gpu');
  assert.equal(classifyExecutionMode({ backend: 'webgl2', rendererString: 'Apple M2 GPU' }), 'native-gpu');

  // Software rasterizers
  assert.equal(classifyExecutionMode({ backend: 'webgl2', rendererString: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)' }), 'software');
  assert.equal(classifyExecutionMode({ backend: 'webgl', rendererString: 'llvmpipe (LLVM 17.0.6, 256 bits)' }), 'software');
  assert.equal(classifyExecutionMode({ backend: 'webgl2', rendererString: 'Microsoft Basic Render Driver' }), 'software');
  assert.equal(classifyExecutionMode({ backend: 'webgl2', rendererString: '' }), 'software');

  // Unsupported GPU
  assert.equal(classifyExecutionMode({ backend: 'unavailable', gpuSupported: false }), 'unsupported-gpu');
  assert.equal(classifyExecutionMode({ backend: 'starting', gpuSupported: false }), 'unsupported-gpu');

  // Fallback CPU / Canvas2D
  assert.equal(classifyExecutionMode({ backend: 'cpu', isFallback: true }), 'fallback');
  assert.equal(classifyExecutionMode({ backend: 'canvas2d', rendererString: 'NVIDIA RTX A5000' }), 'fallback');
  assert.equal(classifyExecutionMode({ backend: 'classic' }), 'fallback');
});

test('assertNoSilentFallback rejects GPU masquerading and unacknowledged context loss', async () => {
  const { assertNoSilentFallback } = await loadLib();

  // Honest software run passes
  assert.equal(assertNoSilentFallback({
    view: 'regional-2d',
    claimedGpuSuccess: true,
    backend: 'webgl2',
    statusText: 'Renderer: WebGL2 · illustrative cinematic water',
    rendererString: 'ANGLE (SwiftShader)',
    executionMode: 'software',
    contextLostTriggered: true,
    postLossBackend: 'cpu',
    postLossStatusText: 'Renderer: CPU Canvas2D (fallback after WebGL2 context loss)'
  }).ok, true);

  // Software masquerading as native-gpu fails
  const fakeNative = assertNoSilentFallback({
    view: 'shoreline-3d',
    claimedGpuSuccess: true,
    backend: 'webgl',
    rendererString: 'SwiftShader Device',
    executionMode: 'native-gpu'
  });
  assert.equal(fakeNative.ok, false);
  assert.match(fakeNative.errors[0], /masquerading as native-gpu/i);

  // Fallback claiming GPU success fails
  const silentFb = assertNoSilentFallback({
    view: 'globe',
    claimedGpuSuccess: true,
    backend: 'canvas2d',
    statusText: 'WebGL active',
    executionMode: 'fallback'
  });
  assert.equal(silentFb.ok, false);
  assert.ok(silentFb.errors.length >= 2);

  // Context loss still claiming WebGL fails
  const silentLoss = assertNoSilentFallback({
    view: 'regional-2d',
    claimedGpuSuccess: true,
    backend: 'webgl2',
    rendererString: 'NVIDIA RTX A5000',
    executionMode: 'native-gpu',
    contextLostTriggered: true,
    postLossBackend: 'webgl2',
    postLossStatusText: 'Renderer: WebGL2'
  });
  assert.equal(silentLoss.ok, false);
  assert.ok(silentLoss.errors.some((e) => /after context loss/i.test(e)));
});

test('summarizeFrameTimings computes percentiles and rejects non-finite, negative and over-cap inputs', async () => {
  const { summarizeFrameTimings, CAPS } = await loadLib();

  const stats = summarizeFrameTimings([10, 12, 14, 16, 16, 16, 18, 20, 22, 32]);
  assert.equal(stats.count, 10);
  assert.equal(stats.minMs, 10);
  assert.equal(stats.maxMs, 32);
  assert.equal(stats.p50Ms, 16);
  assert.ok(stats.p95Ms >= 22 && stats.p95Ms <= 32);
  assert.ok(stats.browserFps > 50 && stats.browserFps < 60);

  assert.throws(() => summarizeFrameTimings([]), /non-empty/);
  assert.throws(() => summarizeFrameTimings([16, Number.NaN]), /Non-finite/);
  assert.throws(() => summarizeFrameTimings([16, Number.POSITIVE_INFINITY]), /Non-finite/);
  assert.throws(() => summarizeFrameTimings([16, -2]), /Non-finite or non-positive/);
  assert.throws(() => summarizeFrameTimings([16, 0]), /Non-finite or non-positive/);
  assert.throws(() => summarizeFrameTimings([CAPS.MAX_DURATION_MS + 1]), /exceeds cap/);
  assert.throws(
    () => summarizeFrameTimings(new Array(CAPS.MAX_FRAMES + 1).fill(16)),
    /exceeds cap/
  );
});

test('evaluatePixelStats rejects blank, flat, and non-finite renders while passing multi-tone views', async () => {
  const { evaluatePixelStats } = await loadLib();

  const valid = evaluatePixelStats(
    { meanR: 72, meanG: 90, meanB: 105, meanL: 86, stdL: 34, nonZeroRatio: 0.98, distinctBuckets: 24 },
    { label: 'shoreline', minNonZeroRatio: 0.8, minStdL: 10, minDistinctBuckets: 6 }
  );
  assert.equal(valid.ok, true);

  const blank = evaluatePixelStats(
    { meanR: 0, meanG: 0, meanB: 0, meanL: 0, stdL: 0, nonZeroRatio: 0, distinctBuckets: 1 },
    { label: 'blank-frame' }
  );
  assert.equal(blank.ok, false);
  assert.ok(blank.errors.some((e) => /blank/i.test(e)));

  const nonFinite = evaluatePixelStats(
    { meanR: Number.NaN, meanG: 50, meanB: 50, meanL: 50, stdL: 20, nonZeroRatio: 1 },
    { label: 'nan-frame' }
  );
  assert.equal(nonFinite.ok, false);
  assert.ok(nonFinite.errors.some((e) => /non-finite/i.test(e)));
});

test('verifyBuildLocks validates pinned experiment lockfiles, bundles and zero external CDN links', async () => {
  const { verifyBuildLocks } = await loadLib();
  const result = verifyBuildLocks(REPO_ROOT, { rebuildCheck: false });
  assert.equal(result.ok, true, `Build-lock check failed: ${result.errors.join('; ')}`);
  assert.equal(result.experiments.length, 2);
  for (const exp of result.experiments) {
    assert.equal(exp.lockfileValid, true, `${exp.name} lockfile must be valid`);
    assert.equal(exp.pinnedDependencies, true, `${exp.name} dependencies must be strictly pinned`);
    assert.equal(exp.bundleExists, true, `${exp.name} committed bundle must exist`);
    assert.match(exp.bundleSha256, /^[0-9a-f]{64}$/);
  }
  assert.equal(result.checkedHtml.length, 5);
  assert.equal(result.dataDigests.length, 4);
});

test('verifyWaterLedgerInvariance proves quality presets never alter water ledger at equal model time', async () => {
  const { verifyWaterLedgerInvariance } = await loadLib();
  const result = verifyWaterLedgerInvariance(REPO_ROOT);
  assert.equal(result.ok, true, `Water-ledger invariance failed: ${result.errors.join('; ')}`);
  assert.equal(result.results.length, 2);
  for (const r of result.results) {
    assert.equal(r.identical, true);
    assert.ok(Number.isFinite(r.integratedSeconds) && r.integratedSeconds > 0);
    assert.ok(r.ledger.initialVolume > 2000000, 'real Lake Michigan baseline volume must be initialized');
    assert.ok(r.ledger.sourceAdded > 0, 'rising scenario must add real water volume');
  }
});

test('context loss triggers explicit callback and clean GPU resource disposal in water and globe renderers', () => {
  // 1. WaterRender WebGL2 context loss + disposal
  let lostFired = false;
  const deleted = { tex: 0, buf: 0, prog: 0 };
  const listeners = {};
  const mockGl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, STATIC_DRAW: 6, FLOAT: 7, TEXTURE_2D: 8, TEXTURE0: 9, TEXTURE1: 10,
    RGBA: 11, UNSIGNED_BYTE: 12, TEXTURE_MIN_FILTER: 13, TEXTURE_MAG_FILTER: 14,
    TEXTURE_WRAP_S: 15, TEXTURE_WRAP_T: 16, NEAREST: 17, LINEAR: 18, CLAMP_TO_EDGE: 19,
    TRIANGLES: 20,
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => '',
    deleteShader: () => {},
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => '',
    useProgram: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    getAttribLocation: () => 0,
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => ({}),
    activeTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    getUniformLocation: () => ({}),
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    viewport: () => {},
    drawArrays: () => {},
    deleteTexture: () => { deleted.tex++; },
    deleteBuffer: () => { deleted.buf++; },
    deleteProgram: () => { deleted.prog++; },
    isContextLost: () => false
  };
  const mockCanvas = {
    width: 128,
    height: 128,
    getContext: (kind) => (kind === 'webgl2' ? mockGl : null),
    addEventListener: (ev, fn) => { listeners[ev] = fn; }
  };
  const wr = WaterRender.createWebGL2Renderer(mockCanvas);
  assert.ok(wr);
  wr.onLost = () => { lostFired = true; };
  assert.equal(typeof listeners.webglcontextlost, 'function');
  let prevented = false;
  listeners.webglcontextlost({ preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(wr.lost, true);
  assert.equal(lostFired, true);
  wr.dispose();
  assert.ok(deleted.buf >= 1 && deleted.prog >= 1);

  // 2. GlobeRender WebGL rejects drawing after context loss and disposes cleanly
  let globeLost = false;
  let globeDeletes = 0;
  const globeGl = {
    FRAGMENT_SHADER: 2, HIGH_FLOAT: 3, VERTEX_SHADER: 1, COMPILE_STATUS: 4, LINK_STATUS: 5,
    ARRAY_BUFFER: 6, STATIC_DRAW: 7, FLOAT: 8, TEXTURE0: 9, TEXTURE_2D: 10, RGBA: 11,
    UNSIGNED_BYTE: 12, TEXTURE_MIN_FILTER: 13, TEXTURE_MAG_FILTER: 14, LINEAR: 15,
    TEXTURE_WRAP_S: 16, TEXTURE_WRAP_T: 17, CLAMP_TO_EDGE: 18, TRIANGLES: 19,
    getShaderPrecisionFormat: () => ({ precision: 23 }),
    createShader: () => ({}),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    createProgram: () => ({}),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    useProgram: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    getAttribLocation: () => 0,
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => ({}),
    activeTexture: () => {},
    bindTexture: () => {},
    texImage2D: () => {},
    texSubImage2D: () => {},
    texParameteri: () => {},
    getUniformLocation: () => ({}),
    uniform1i: () => {},
    uniform2f: () => {},
    uniform1f: () => {},
    uniform3fv: () => {},
    viewport: () => {},
    drawArrays: () => {},
    isContextLost: () => globeLost,
    deleteTexture: () => { globeDeletes++; },
    deleteBuffer: () => { globeDeletes++; },
    deleteProgram: () => { globeDeletes++; },
    deleteShader: () => { globeDeletes++; }
  };
  const globeCanvas = { width: 200, height: 200, getContext: () => globeGl };
  const tex = new Uint8Array(GlobeCore.COLS * GlobeCore.ROWS * 4);
  const gr = GlobeRender.webglRenderer(GlobeCore, globeCanvas, tex);
  gr.dispose();
  assert.equal(globeDeletes, 7);
  globeLost = true;
  assert.throws(() => gr.draw(GlobeCore.view(42, -87, 1)), /context lost/i);
});
