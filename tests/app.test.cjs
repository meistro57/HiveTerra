'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../HiveTerra');
const fixture = require('../HiveTerra/data/synthetic-saddle.json');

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
    fetch: async () => ({ok: true, json: async () => fixture}),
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
  for (const name of ['solver.js','app.js']) {
    vm.runInContext(fs.readFileSync(path.join(root,name),'utf8'),sandbox,{filename:name});
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.match(get('projectReadout').textContent,/Synthetic saddle/);
  assert.ok(draws>0);
  assert.notEqual(get('volumeReadout').textContent,'0 m3');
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
