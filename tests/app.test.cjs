'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../HiveTerra');
const fixture = require('../HiveTerra/data/synthetic-saddle.json');
const measured = require('../HiveTerra/data/lake-michigan-illinois-beach.json');

test('browser glue boots and renders the actual validated arrays; supports controls and masked import', async () => {
  const ids = new Map();
  let draws = 0, frame = 0;
  const alerts = [];
  const context = {
    createImageData: (w,h) => ({ data: new Uint8ClampedArray(w*h*4) }),
    putImageData() {}, drawImage() { draws++; }, clearRect() {},
    strokeRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}
  };
  function element(id) {
    const el = { value: '', textContent: '', innerHTML: '', width: 720, height: 480,
      min: '-20', max: '20', parentElement: {clientWidth: 400}, handlers: {},
      getContext: () => context, addEventListener(name, callback) { this.handlers[name] = callback; },
      dispatch(name, event = {}) { this.handlers[name].call(this, event); } };
    ids.set(id,el);
    return el;
  }
  const get = id => ids.get(id) || element(id);
  get('mode').value = 'ocean';
  get('view').value = 'depth';
  get('riseRate').value = '0.5';
  get('playback').value = '60';
  const sandbox = {
    document: {getElementById: get, createElement: () => ({getContext: () => context})},
    fetch: async url => ({ok: true, json: async () => url.includes('lake-michigan') ? measured : fixture}),
    performance: {now: () => 0},
    requestAnimationFrame: () => ++frame, cancelAnimationFrame() {},
    alert: msg => alerts.push(msg),
    FileReader: class {
      readAsText(file) { this.result = file.contents; this.onload(); }
    },
    addEventListener() {}
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const name of ['solver.js','terrain.js','water-render.js','app.js']) {
    vm.runInContext(fs.readFileSync(path.join(root,name),'utf8'),sandbox,{filename:name});
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.match(get('projectReadout').textContent,/Illinois Beach/);
  assert.equal(get('mode').value,'lake');
  assert.equal(get('mode').disabled,true);
  assert.equal(get('targetLevel').value,'176');
  assert.match(get('provenanceReadout').textContent,/IGLD85/);
  assert.match(get('renderStatus').textContent,/CPU Canvas2D|Canvas2D fallback/);
  assert.equal(get('targetLevel').min,'166');
  get('scenarioPreset').value='surge'; get('scenarioPreset').dispatch('change');
  assert.equal(get('targetLevel').value,'176.5');
  assert.equal(get('targetValue').textContent,'176.5');
  assert.match(get('scenarioNote').textContent,/Hypothetical/);
  get('scenarioPreset').value='ice-melt'; get('scenarioPreset').dispatch('change');
  assert.equal(get('targetLevel').value,'176.8');
  assert.equal(get('riseRate').value,'0.1');
  assert.match(get('scenarioNote').textContent,/IPCC AR6/);
  assert.match(get('scenarioNote').textContent,/Great Lakes/);
  get('targetLevel').value='176'; get('targetLevel').dispatch('input');
  assert.equal(get('scenarioPreset').value,'manual');
  assert.match(get('scenarioNote').textContent,/Manual scenario/);
  get('riseRate').value='0.5'; get('riseRate').dispatch('input');
  get('targetLevel').value='180';
  get('reset').dispatch('click');
  assert.match(get('levelReadout').textContent,/176/);
  get('terrainPreset').value='synthetic';get('terrainPreset').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.match(get('projectReadout').textContent,/Synthetic saddle/);
  assert.equal(get('scenarioPreset').value,'manual');
  assert.equal(get('mode').disabled,false);
  assert.ok(draws>0);
  assert.notEqual(get('volumeReadout').textContent,'0 m3');
  get('renderer').value = 'cpu'; get('renderer').dispatch('change');
  assert.match(get('renderStatus').textContent,/CPU Canvas2D/);
  get('renderer').value = 'webgl2'; get('renderer').dispatch('change');
  assert.match(get('renderStatus').textContent,/CPU fallback/);
  get('renderer').value = 'webgpu'; get('renderer').dispatch('change');
  assert.match(get('renderStatus').textContent,/CPU fallback/);
  get('quality').value = 'performance';
  get('quality').dispatch('change');
  assert.ok(draws > 0);
  get('step').dispatch('click');
  assert.equal(get('elapsed').textContent,'1 s');
  get('reset').dispatch('click');
  assert.equal(get('elapsed').textContent,'0 s');
  let checkedMask;
  const original = sandbox.HiveTerraSolver.createSimulation;
  sandbox.HiveTerraSolver.createSimulation = (data,opts) => {
    checkedMask = Array.from(data.mask);
    return original(data,opts);
  };
  const data={format:'hiveterra-grid-v1',name:'masked',units:'m',verticalDatum:'test',
    cols:3,rows:3,cellSize:10,elevation:[0,0,0,0,2,0,0,0,0],mask:[0,1,1,1,1,1,1,1,1]};
  get('terrainFile').dispatch('change',{target:{files:[{name:'test.json',contents:JSON.stringify(data)}]}});
  assert.match(get('projectReadout').textContent,/masked/);
  assert.deepEqual(checkedMask,data.mask);
  get('mode').value='lake';get('mode').dispatch('change');
  get('step').dispatch('click');
  assert.ok(Math.abs(parseFloat(get('residualReadout').textContent))<1e-6);
  assert.deepEqual(alerts,[]);
});
