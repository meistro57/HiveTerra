'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const wr = require('../HiveTerra/water-render.js');
const solver = require('../HiveTerra/solver.js');
const terrainModule = require('../HiveTerra/terrain.js');
const saddle = require('../HiveTerra/data/synthetic-saddle.json');

function luminance(rgb) {
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

function sampleGrid() {
  const grid = {
    format: 'hiveterra-grid-v2',
    cols: 3,
    rows: 3,
    cellSize: 10,
    min: 0,
    max: 10,
    elevation: new Float64Array([0, 0, 0, 0, 0, 0, 0, 0, 0]),
    cells: Uint8Array.from([0, 1, 1, 1, 1, 1, 1, 1, 2]),
    inside: Uint8Array.from([0, 1, 1, 1, 1, 1, 1, 1, 0])
  };
  const sim = {
    depth: new Float32Array([0, 0.05, 3, 0.2, 1, 4.5, 0, 2, 0]),
    speed: new Float32Array([0, 0.2, 0.1, 0.3, 0.5, 0.4, 0, 0.2, 0]),
    sea: { level: 5 }
  };
  return { grid, sim };
}

test('CPU shading preserves special-cell colours and exact no-data/reservoir rules', () => {
  const { grid, sim } = sampleGrid();
  const out = wr.renderPixels(grid, sim, { width: 3, height: 3, time: 0, view: 'depth', seaLevel: 5, speedScale: 0.5 });
  assert.equal(out.length, 3 * 3 * 4);
  assert.deepEqual(Array.from(out.slice(0, 4)), [85, 85, 85, 255], 'no-data is blocked grey');
  assert.deepEqual(Array.from(out.slice(32, 36)), [8, 39, 61, 255], 'v2 reservoir below the level is dark blue');
  const legacy = Object.assign({}, grid, { format: 'hiveterra-grid-v1', elevation: new Float64Array(9).fill(99) });
  const legacyOut = wr.renderPixels(legacy, sim, { width: 3, height: 3, time: 0, view: 'depth', seaLevel: 5, speedScale: 0.5 });
  assert.deepEqual(Array.from(legacyOut.slice(32, 36)), [8, 39, 61, 255], 'legacy v1 source remains dark blue regardless of elevation');
});

test('depth-dependent colour darkens and shifts blue with depth while shallow water reveals terrain', () => {
  const shallow = wr.depthColor(0.25);
  const mid = wr.depthColor(1.5);
  const deep = wr.depthColor(8);
  assert.ok(luminance(shallow) > luminance(deep), 'deep water is darker than shallow water');
  assert.ok((deep[2] / Math.max(1, deep[0])) > (shallow[2] / Math.max(1, shallow[0])), 'deep water is bluer');
  assert.ok(shallow[2] > deep[2], 'shallow turquoise is brighter than deep blue');

  const { grid, sim } = sampleGrid();
  const deepPix = wr.renderPixels(grid, sim, { width: 3, height: 3, time: 0, view: 'depth', seaLevel: 5, speedScale: 0.5 });
  const dryGrid = {
    format: 'hiveterra-grid-v1', cols: 3, rows: 3, cellSize: 10, min: 0, max: 10,
    elevation: new Float64Array([2, 2, 2, 2, 2, 2, 2, 2, 2]),
    cells: Uint8Array.from([1, 1, 1, 1, 1, 1, 1, 1, 1]),
    inside: Uint8Array.from([1, 1, 1, 1, 1, 1, 1, 1, 1])
  };
  const drySim = { depth: new Float32Array(9), speed: new Float32Array(9), sea: { level: 1 } };
  const dryOut = wr.renderPixels(dryGrid, drySim, { width: 3, height: 3, time: 0, view: 'depth', seaLevel: 1, speedScale: 0.5 });
  const wetPix = Array.from(deepPix.slice(4 * 5, 4 * 5 + 3));
  const dryPix = Array.from(dryOut.slice(4 * 5, 4 * 5 + 3));
  assert.notDeepEqual(wetPix, dryPix, 'immersed cell differs from dry terrain');
});

test('ripples are directional and time-varying; flux modulates ripples and foam, reflections are nonzero', () => {
  const n0 = wr.rippleNormal(1.2, 0.8, 0, 0.8, 0.6, 0);
  const n1 = wr.rippleNormal(1.2, 0.8, 1.7, 0.8, 0.6, 0);
  const nWind = wr.rippleNormal(1.2, 0.8, 0, -0.8, -0.6, 0);
  const nFlux = wr.rippleNormal(1.2, 0.8, 0, 0.8, 0.6, 1);
  assert.notDeepEqual(n0, n1, 'ripples animate over time');
  assert.notDeepEqual(n0, nWind, 'ripples follow the wind direction');
  assert.notDeepEqual(n0, nFlux, 'solver flux proxy changes ripple amplitude/speed');
  assert.ok(Math.hypot(nFlux[0], nFlux[1]) > Math.hypot(n0[0], n0[1]));

  assert.equal(wr.foamAmount(0, 0, 0, 0, 0.8, 0.6, 0), 0, 'dry land has no foam');
  assert.equal(wr.foamAmount(5, 0, 0, 0, 0.8, 0.6, 0), 0, 'deep water has no shoreline foam');
  const calmFoam = wr.foamAmount(0.1, 1, 1, 0.4, 0.8, 0.6, 0);
  const fluxFoam = wr.foamAmount(0.1, 1, 1, 0.4, 0.8, 0.6, 1);
  assert.ok(calmFoam > 0);
  assert.ok(fluxFoam >= calmFoam, 'flux proxy can increase shoreline foam');

  let maxSpec = 0, maxFresnel = 0;
  for (let i = 0; i < 20; i++) {
    const terms = wr.opticalTerms(1, 1.2 + i * 0.3, 0.8, i * 0.7, 0.8, 0.6, 0.4);
    maxSpec = Math.max(maxSpec, terms.specular);
    maxFresnel = Math.max(maxFresnel, terms.fresnel);
    assert.ok(terms.skyMix >= 0 && terms.skyMix <= 1);
    assert.ok(terms.shade >= 0.8 && terms.shade <= 1);
  }
  assert.ok(maxSpec > 0, 'sun reflection produces specular highlights');
  assert.ok(maxFresnel > 0.03, 'Fresnel reflection varies with ripple normal');
});

test('CPU water animation changes only wet pixels, respects speed view, and never mutates terrain or solver', () => {
  const { grid, sim } = sampleGrid();
  const gridSnapshot = {
    elev: Array.from(grid.elevation), cells: Array.from(grid.cells), inside: Array.from(grid.inside)
  };
  const simSnapshot = {
    depth: Array.from(sim.depth), speed: Array.from(sim.speed), level: sim.sea.level
  };
  const a = wr.renderPixels(grid, sim, { width: 3, height: 3, time: 0, view: 'depth', seaLevel: 5, speedScale: 0.5 });
  const b = wr.renderPixels(grid, sim, { width: 3, height: 3, time: 2.5, view: 'depth', seaLevel: 5, speedScale: 0.5 });
  const wetIndex = 4;
  assert.notDeepEqual(Array.from(a.slice(wetIndex * 4, wetIndex * 4 + 3)), Array.from(b.slice(wetIndex * 4, wetIndex * 4 + 3)),
    'ripple phase changes wet shading over time');
  assert.deepEqual(Array.from(a.slice(0, 4)), Array.from(b.slice(0, 4)), 'no-data is unaffected by animation');
  const dryIndex = 0;
  assert.deepEqual(Array.from(a.slice(dryIndex * 4, dryIndex * 4 + 3)), Array.from(b.slice(dryIndex * 4, dryIndex * 4 + 3)));
  const speed = wr.renderPixels(grid, sim, { width: 3, height: 3, time: 0, view: 'speed', seaLevel: 5, speedScale: 0.5 });
  assert.notDeepEqual(Array.from(a.slice(wetIndex * 4, wetIndex * 4 + 3)), Array.from(speed.slice(wetIndex * 4, wetIndex * 4 + 3)),
    'speed proxy view remains distinct from depth shading');
  assert.deepEqual(Array.from(grid.elevation), gridSnapshot.elev);
  assert.deepEqual(Array.from(grid.cells), gridSnapshot.cells);
  assert.deepEqual(Array.from(grid.inside), gridSnapshot.inside);
  assert.deepEqual(Array.from(sim.depth), simSnapshot.depth);
  assert.deepEqual(Array.from(sim.speed), simSnapshot.speed);
  assert.equal(sim.sea.level, simSnapshot.level);
  assert.deepEqual(Array.from(wr.terrainColor(5, 0, 10)), [127, 103, 79]);
});

test('texture packing helpers honour states, reuse scratch buffers and stay finite', () => {
  const { grid, sim } = sampleGrid();
  const terrain = wr.packTerrainTexture(grid);
  assert.equal(terrain.length, grid.cols * grid.rows * 4);
  assert.equal(terrain[1], 0);
  assert.equal(terrain[4 + 1], 1);
  assert.equal(terrain[8 * 4 + 1], 2);
  const reused = wr.packTerrainTexture(grid, terrain);
  assert.equal(reused, terrain, 'terrain scratch buffer is reused');
  const water = wr.packWaterTexture(grid, sim);
  assert.equal(water[4], sim.depth[1]);
  assert.equal(water[5], sim.speed[1]);
  const reusedWater = wr.packWaterTexture(grid, sim, water);
  assert.equal(reusedWater, water, 'water scratch buffer is reused');
  for (const value of water) assert.ok(Number.isFinite(value));
});

test('quality profiles and backend fallback chains are device-aware', () => {
  assert.equal(wr.resolveQuality('high').cpuMaxSide, wr.QUALITY.high.cpuMaxSide);
  assert.equal(wr.resolveQuality('performance').gpuMaxSide, wr.QUALITY.performance.gpuMaxSide);
  assert.equal(wr.resolveQuality('auto', {}).name, 'balanced');
  const lowEnd = wr.resolveQuality('auto', {
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel)', hardwareConcurrency: 4, deviceMemory: 4 }
  });
  assert.equal(lowEnd.name, 'performance');
  assert.ok(lowEnd.cpuMaxSide < wr.QUALITY.high.cpuMaxSide);
  const pi = wr.resolveQuality('auto', { navigator: { userAgent: 'Raspberry Pi aarch64' } });
  assert.equal(pi.name, 'performance');
  const desktop = wr.resolveQuality('auto', { navigator: { userAgent: 'Desktop', hardwareConcurrency: 16, deviceMemory: 16 } });
  assert.equal(desktop.name, 'high');
  const reduced = wr.resolveQuality('auto', {
    navigator: { userAgent: 'Desktop', hardwareConcurrency: 16, deviceMemory: 16 },
    matchMedia: query => ({ matches: query.includes('prefers-reduced-motion') })
  });
  assert.equal(reduced.reduceMotion, true);
  assert.equal(reduced.name, 'performance');

  assert.equal(wr.pickBackend('auto', { webgpu: true, webgl2: true }).backend, 'webgpu');
  assert.equal(wr.pickBackend('auto', { webgpu: false, webgl2: true }).backend, 'webgl2');
  assert.equal(wr.pickBackend('auto', {}).backend, 'cpu');
  const forcedWebGPU = wr.pickBackend('webgpu', { webgpu: false, webgl2: true });
  assert.equal(forcedWebGPU.backend, 'webgl2');
  assert.equal(forcedWebGPU.fallback, true);
  const forcedGL = wr.pickBackend('webgl2', { webgpu: true, webgl2: false });
  assert.equal(forcedGL.backend, 'cpu');
  assert.equal(forcedGL.fallback, true);
  assert.equal(wr.pickBackend('cpu', { webgpu: true, webgl2: true }).fallback, false);

  assert.equal(wr.canUseWebGPU({ navigator: null }), false);
  assert.equal(wr.canUseWebGPU({ navigator: { gpu: {} } }), false);
  assert.equal(wr.canUseWebGPU({ navigator: { gpu: { requestAdapter() {} } } }), true);
});

test('shader sources are self-contained ES3/WGSL and free of external assets', () => {
  const glslV = wr.glslSources.vertex;
  const glslF = wr.glslSources.fragment;
  const wgsl = wr.wgslSource;
  assert.match(glslV, /^#version 300 es/);
  assert.match(glslF, /^#version 300 es/);
  for (const needle of ['texelFetch', 'uTerrain', 'uWater', 'foamAmount', 'rippleNormal', 'shadeWater', 'fresnel']) {
    assert.ok(glslF.includes(needle), 'GLSL fragment includes ' + needle);
  }
  assert.ok(!glslF.includes('gl_FragColor'));
  for (const needle of ['@vertex', '@fragment', 'textureLoad', 'struct Params', 'rippleNormal', 'foamAmount']) {
    assert.ok(wgsl.includes(needle), 'WGSL includes ' + needle);
  }
  const moduleSource = fs.readFileSync(path.join(__dirname, '../HiveTerra/water-render.js'), 'utf8');
  assert.ok(!/https?:\/\//.test(moduleSource), 'renderer uses no external URLs or CDNs');
  assert.ok(!/\bTHREE\b|react|three\/tsl/.test(moduleSource), 'renderer stays dependency-free');
});

function fakeWebGL2(options) {
  const opts = options || {};
  const calls = {
    texImage2D: 0, texSubImage2D: 0, drawArrays: 0, deleteShader: 0,
    deleteProgram: 0, deleteTexture: 0, deleteBuffer: 0, sources: []
  };
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, COMPILE_STATUS: 3, LINK_STATUS: 4,
    ARRAY_BUFFER: 5, STATIC_DRAW: 6, FLOAT: 7, TRIANGLES: 8, TEXTURE_2D: 9,
    TEXTURE0: 10, TEXTURE1: 11, TEXTURE_MIN_FILTER: 12, TEXTURE_MAG_FILTER: 13,
    TEXTURE_WRAP_S: 14, TEXTURE_WRAP_T: 15, NEAREST: 16, CLAMP_TO_EDGE: 17,
    RGBA32F: 18, RGBA: 19
  };
  const methods = {
    createShader: type => ({ type }),
    shaderSource: (shader, source) => { shader.source = source; calls.sources.push(source); },
    compileShader: shader => { shader.compiled = !(typeMatches(shader, gl.FRAGMENT_SHADER) && opts.failFragment); },
    getShaderParameter: shader => shader.compiled,
    getShaderInfoLog: () => 'mock shader failure',
    deleteShader: () => { calls.deleteShader++; },
    createProgram: () => ({ linked: false }),
    attachShader: () => {},
    linkProgram: program => { program.linked = !opts.failLink; },
    getProgramParameter: program => program.linked,
    getProgramInfoLog: () => 'mock link failure',
    deleteProgram: () => { calls.deleteProgram++; },
    useProgram: () => {},
    createBuffer: () => ({}),
    bindBuffer: () => {},
    bufferData: () => {},
    getAttribLocation: () => 0,
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    getUniformLocation: (program, name) => ({ name }),
    createTexture: () => ({}),
    activeTexture: () => {},
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => { calls.texImage2D++; },
    texSubImage2D: () => { calls.texSubImage2D++; },
    uniform1i: () => {},
    uniform1f: () => {},
    uniform2f: () => {},
    viewport: () => {},
    drawArrays: () => { calls.drawArrays++; },
    deleteTexture: () => { calls.deleteTexture++; },
    deleteBuffer: () => { calls.deleteBuffer++; },
    isContextLost: () => false
  };
  function typeMatches(shader, type) { return shader && shader.type === type; }
  Object.assign(gl, methods);
  const canvas = {
    width: 0, height: 0, listeners: {},
    getContext: type => type === 'webgl2' ? gl : null,
    addEventListener: (name, cb) => { canvas.listeners[name] = cb; }
  };
  return { gl, canvas, calls };
}

test('WebGL2 renderer compiles shaders, draws, resizes and disposes GPU resources', async () => {
  const { gl, canvas, calls } = fakeWebGL2();
  const renderer = wr.createWebGL2Renderer(canvas);
  assert.ok(renderer);
  assert.equal(renderer.backend, 'webgl2');
  assert.ok(calls.sources.some(s => s.includes('texelFetch')));
  const { grid, sim } = sampleGrid();
  const frame = { grid, sim, time: 1, view: 'depth', windX: 0.8, windY: 0.6, seaLevel: 5, speedScale: 0.5 };
  renderer.resize(320, 200);
  assert.equal(canvas.width, 320);
  assert.equal(canvas.height, 200);
  assert.equal(renderer.draw(frame), true);
  assert.equal(calls.texImage2D, 2);
  assert.equal(calls.drawArrays, 1);
  assert.equal(renderer.draw(frame), true);
  assert.ok(calls.texSubImage2D >= 1, 'water texture updates without rebuilding static terrain');
  let lostEvents = 0;
  renderer.onLost = () => { lostEvents++; };
  canvas.listeners.webglcontextlost({ preventDefault() {} });
  assert.equal(renderer.lost, true);
  assert.equal(lostEvents, 1);
  assert.throws(() => renderer.draw(frame), /context lost/);
  renderer.dispose();
  assert.equal(calls.deleteTexture, 2);
  assert.equal(calls.deleteBuffer, 1);
  assert.equal(calls.deleteProgram, 1);
  assert.ok(calls.deleteShader >= 2, 'shaders are deleted after link');

  const broken = fakeWebGL2({ failFragment: true });
  assert.equal(wr.createWebGL2Renderer(broken.canvas), null, 'compile failure falls back cleanly');
  assert.ok(broken.calls.deleteShader >= 1, 'compile failure cleans shaders');
  const linkFail = fakeWebGL2({ failLink: true });
  assert.equal(wr.createWebGL2Renderer(linkFail.canvas), null);
  assert.ok(linkFail.calls.deleteProgram >= 1, 'link failure cleans program');
  assert.ok(linkFail.calls.deleteShader >= 2, 'link failure cleans shaders');
  assert.equal(wr.createWebGL2Renderer({ getContext: () => ({ createImageData() {} }) }), null,
    'non-WebGL2 contexts are rejected');
  assert.equal(await wr.createWebGPURenderer({ getContext: () => null }, { navigator: null }), null);
});

function fakeWebGPU(options) {
  const opts = options || {};
  const calls = {
    writeTexture: 0, writeBuffer: 0, submit: 0, draw: 0, destroyTex: 0,
    destroyBuffer: 0, destroyDevice: 0, bindGroups: 0, configured: 0, shader: ''
  };
  const lost = new Promise(() => {});
  const device = {
    lost,
    queue: {
      writeTexture: () => { calls.writeTexture++; },
      writeBuffer: () => { calls.writeBuffer++; },
      submit: () => { calls.submit++; }
    },
    createShaderModule: desc => {
      calls.shader = desc.code;
      return {
        getCompilationInfo: async () => ({
          messages: opts.compileError ? [{ type: 'error', message: 'mock WGSL error' }] : []
        })
      };
    },
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: () => ({ destroy: () => { calls.destroyBuffer++; } }),
    createTexture: () => ({ createView: () => ({}), destroy: () => { calls.destroyTex++; } }),
    createBindGroup: () => { calls.bindGroups++; return {}; },
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline() {}, setBindGroup() {}, draw: n => { calls.draw = n; }, end() {}
      }),
      finish: () => ({})
    }),
    destroy: () => { calls.destroyDevice++; }
  };
  const gpuContext = {
    configure: () => { calls.configured++; },
    getCurrentTexture: () => ({ createView: () => ({}) })
  };
  const canvas = {
    width: 0, height: 0,
    getContext: type => type === 'webgpu' ? gpuContext : null
  };
  const gpu = {
    getPreferredCanvasFormat: () => 'bgra8unorm',
    requestAdapter: async () => opts.noAdapter ? null : ({ requestDevice: async () => device })
  };
  return { canvas, gpu, calls, device };
}

test('WebGPU renderer creates pipeline/textures, draws, destroys old textures and disposes device', async () => {
  const { canvas, gpu, calls } = fakeWebGPU();
  const renderer = await wr.createWebGPURenderer(canvas, { navigator: { gpu } });
  assert.ok(renderer, 'mock WebGPU initializes');
  assert.equal(renderer.backend, 'webgpu');
  assert.match(calls.shader, /@vertex/);
  assert.match(calls.shader, /@fragment/);
  assert.equal(calls.configured, 1);
  const { grid, sim } = sampleGrid();
  const frame = { grid, sim, time: 1, view: 'depth', windX: 0.8, windY: 0.6, seaLevel: 5, speedScale: 0.5 };
  renderer.resize(300, 180);
  assert.equal(canvas.width, 300);
  assert.equal(renderer.draw(frame), true);
  renderer.draw(frame);
  assert.equal(calls.bindGroups, 1);
  assert.equal(calls.submit, 2);
  assert.equal(calls.draw, 3);
  assert.ok(calls.writeTexture >= 3, 'terrain uploaded once and water each frame');
  assert.ok(calls.writeBuffer >= 2);
  const secondGrid = Object.assign({}, grid, { cols: 3, rows: 3 });
  renderer.draw(Object.assign({}, frame, { grid: secondGrid }));
  assert.ok(calls.destroyTex >= 2, 'old grid textures are destroyed before replacement');
  renderer.dispose();
  assert.ok(calls.destroyTex >= 2);
  assert.equal(calls.destroyBuffer, 1);
  assert.equal(calls.destroyDevice, 1);

  const noAdapter = await wr.createWebGPURenderer(fakeWebGPU({ noAdapter: true }).canvas, {
    navigator: { gpu: fakeWebGPU({ noAdapter: true }).gpu }
  });
  assert.equal(noAdapter, null);
  const compileFail = fakeWebGPU({ compileError: true });
  const failed = await wr.createWebGPURenderer(compileFail.canvas, { navigator: { gpu: compileFail.gpu } });
  assert.equal(failed, null, 'WGSL compile error rejects the backend');
  assert.equal(compileFail.calls.destroyDevice, 1, 'failed init destroys the device');
});

test('rendering never alters solver state and gradual rise is independent of playback chunking', () => {
  const grid = terrainModule.parse(saddle, 'synthetic', solver);
  const opts = { mode: 'ocean', targetLevel: 5, riseRate: 0, buildup: 0, maxDt: 10, maxSubsteps: 20 };
  const simA = solver.createSimulation(grid.solverInput, opts);
  const simB = solver.createSimulation(grid.solverInput, opts);
  simA.reset(5, 'ocean');
  simB.reset(5, 'ocean');
  simA.setTarget(10, 'ocean');
  simB.setTarget(10, 'ocean');
  const riseRate = 3.6;
  for (let i = 0; i < 60; i++) {
    simA.step(1, riseRate);
    renderCheck(simA, grid);
  }
  for (let i = 0; i < 12; i++) {
    simB.step(5, riseRate);
    renderCheck(simB, grid);
  }
  function renderCheck(sim, g) {
    const before = { elapsed: sim.stats.elapsed, volume: sim.totalVolume(), balance: sim.massBalance() };
    wr.renderPixels(g, sim, { width: 12, height: 8, time: 1.5, view: 'depth', speedScale: 0.2 });
    assert.equal(sim.stats.elapsed, before.elapsed, 'rendering does not advance solver time');
    assert.equal(sim.totalVolume(), before.volume, 'rendering does not change water volume');
    assert.equal(sim.massBalance(), before.balance);
  }
  assert.ok(Math.abs(simA.stats.elapsed - simB.stats.elapsed) < 1e-9);
  assert.ok(Math.abs(simA.sea.level - simB.sea.level) < 1e-9, 'playback chunking does not change rise');
  assert.ok(simA.sea.level > 5 && simA.sea.level < 10, 'level rises gradually toward the target');
  assert.ok(Math.abs(simA.sea.level - (5 + riseRate * simA.stats.elapsed / 3600)) < 1e-9);
  assert.ok(Math.abs(simA.massBalance()) < 1e-6);
  assert.ok(Math.abs(simB.massBalance()) < 1e-6);
});
