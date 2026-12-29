'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '../HiveTerra');
const solver = require('../HiveTerra/solver.js');
const terrain = require('../HiveTerra/terrain.js');
const measured = require('../HiveTerra/data/lake-michigan-illinois-beach.json');
const globeManifest = require('../HiveTerra/data/globe/manifest.json');

test('reproducible water-ledger equality: cockpit UI produces bit-for-bit identical ledger to direct solver', async () => {
  // Reference baseline directly from HiveTerraSolver + HiveTerraTerrain (unchanged physics).
  const grid = terrain.parse(measured, 'Illinois Beach', solver);
  const refSim = solver.createSimulation(grid.solverInput, {
    cellSize: grid.cellSize, mode: 'lake', targetLevel: 176,
    minDepth: 1e-4, maxDepth: 400, maxDt: 10, maxSubsteps: 20, exchange: 0.05, buildup: 0.05
  });
  refSim.reset(176, 'lake');
  refSim.setTarget(176.5, 'lake'); // storm surge (+0.5 m)
  for (let i = 0; i < 10; i++) refSim.step(1, 0.5);

  // Run the exact same scenario through index.html's app.js + observatory.js cockpit in Node vm.
  const ids = new Map();
  const ctx2d = {
    createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    putImageData() {}, drawImage() {}, clearRect() {},
    strokeRect() {}, beginPath() {}, closePath() {}, arc() {}, fill() {},
    moveTo() {}, lineTo() {}, stroke() {}, save() {}, restore() {},
    setTransform() {}, measureText: t => ({ width: t.length * 7 }), strokeText() {}, fillText() {}
  };
  function makeEl(id) {
    const el = {
      id, value: '', textContent: '', innerHTML: '', hidden: false,
      width: 720, height: 480, min: '-20', max: '20',
      dataset: {}, style: {}, parentElement: { clientWidth: 720 },
      handlers: {},
      getContext: t => (t === '2d' ? ctx2d : null),
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 720, height: 480 }),
      setAttribute(k, v) { this['attr_' + k] = v; },
      addEventListener(n, cb) { (this.handlers[n] = this.handlers[n] || []).push(cb); },
      dispatchEvent(ev) { for (const cb of (this.handlers[ev.type] || [])) cb.call(this, ev); },
      dispatch(n, ev = {}) { for (const cb of (this.handlers[n] || [])) cb.call(this, ev); }
    };
    ids.set(id, el);
    return el;
  }
  const get = id => ids.get(id) || makeEl(id);
  get('mode').value = 'lake';
  get('view').value = 'depth';
  get('riseRate').value = '0.5';
  get('playback').value = '60';

  const sandbox = {
    document: {
      getElementById: get,
      body: { dataset: {} },
      createElement: () => ({ getContext: t => (t === '2d' ? ctx2d : null) })
    },
    location: { search: '?mode=inspect', href: '' },
    URLSearchParams,
    Event: class { constructor(type) { this.type = type; } },
    Map,
    devicePixelRatio: 1,
    performance: { now: () => 0 },
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    alert: msg => { throw new Error('Unexpected alert: ' + msg); },
    FileReader: class {},
    addEventListener() {},
    fetch: async url => {
      if (url.includes('manifest.json')) return { ok: true, json: async () => globeManifest };
      if (url.endsWith('.i16')) {
        const b = fs.readFileSync(path.join(root, url));
        return { ok: true, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
      }
      return { ok: true, json: async () => measured };
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const name of ['globe-core.js', 'globe-geo.js', 'globe-render.js', 'solver.js', 'terrain.js', 'water-render.js', 'app.js', 'observatory.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, name), 'utf8'), sandbox, { filename: name });
  }
  await new Promise(r => setTimeout(r, 40));

  // Verify ?mode=inspect deep link opened inspection mode with drawer closed.
  assert.equal(sandbox.__HIVETERRA_OBSERVATORY__.getState().mode, 'inspect');
  assert.equal(sandbox.__HIVETERRA_OBSERVATORY__.getState().drawerOpen, false);

  // Trigger Storm Surge (+0.5 m) and 10 x 1 s steps via UI buttons.
  get('scenarioPreset').value = 'surge';
  get('scenarioPreset').dispatch('change');
  for (let i = 0; i < 10; i++) get('step').dispatch('click');

  const uiLedger = sandbox.__HIVETERRA_APP__.getState().ledger;
  assert.equal(uiLedger.elapsed, refSim.stats.elapsed);
  assert.equal(uiLedger.level, refSim.sea.level);
  assert.equal(uiLedger.targetLevel, refSim.sea.targetLevel);
  assert.equal(uiLedger.totalVolume, refSim.totalVolume());
  assert.equal(uiLedger.initialVolume, refSim.stats.initialVolume);
  assert.equal(uiLedger.sourceAdded, refSim.stats.sourceAdded);
  assert.equal(uiLedger.sourceRemoved, refSim.stats.sourceRemoved);
  assert.equal(uiLedger.boundaryOut, refSim.stats.boundaryOut);
  assert.equal(uiLedger.residual, refSim.massBalance());

  // Verify progressive disclosure drawer & mode switching work cleanly.
  sandbox.__HIVETERRA_OBSERVATORY__.setDrawer(true);
  assert.equal(get('inspectorDrawer').hidden, false);
  sandbox.__HIVETERRA_OBSERVATORY__.setMode('earth');
  assert.equal(get('earthLayer').hidden, false);
  assert.equal(get('inspectLayer').hidden, true);
});
