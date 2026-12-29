'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validate, createSimulation } = require('../HiveTerra/solver.js');
const saddle = require('../HiveTerra/data/synthetic-saddle.json');

function grid(cols, rows, elevation, mask, cellSize = 10) {
  return { cols, rows, elevation, mask, cellSize };
}
function check(sim, tolerance = 1e-6) {
  assert.ok(Math.abs(sim.massBalance()) <= tolerance + 1e-12 * (
    sim.stats.initialVolume + sim.stats.sourceAdded + sim.stats.sourceRemoved),
  'mass residual: ' + sim.massBalance());
  for (const h of sim.water) assert.ok(Number.isFinite(h) && h >= 0);
  for (const v of sim.speed) assert.ok(Number.isFinite(v) && v >= 0);
  assert.equal(sim.stats.lastInflow, sim.stats.lastOutflow);
}

test('original saddle conserves tracked water across 200 held-level steps', () => {
  const input = JSON.stringify(saddle);
  const sim = createSimulation(saddle, { targetLevel: 5 });
  assert.ok(sim.stats.initialVolume > 0);
  assert.equal(sim.stats.sourceAdded, 0);
  assert.equal(sim.stats.sourceRemoved, 0);
  assert.ok(sim.depth.some(h => h > 0), 'reset/initial state renders water immediately');
  for (let i = 0; i < 200; i++) { sim.step(10); check(sim); }
  assert.ok(sim.stats.sourceAdded > 0);
  assert.equal(JSON.stringify(saddle), input, 'terrain is never mutated');
});

test('typed terrain input respects supplied source mask and makes defensive copy', () => {
  const e = new Float64Array(9);
  const m = Uint8Array.from([0,1,1,1,1,1,1,1,1]);
  const d = grid(3,3,e,m);
  const checked = validate(d);
  e[1] = 99; m[0] = 1;
  assert.equal(checked.elevation[1], 0);
  assert.equal(checked.inside[0], 0);
  m[0] = 2;
  assert.throws(() => validate(d), /mask/);
  assert.throws(() => validate(grid(3,3,[null,...Array(8).fill(0)])), /elevation/);
});

test('ocean boundary drains below terrain and reset starts a new ledger', () => {
  const sim = createSimulation(grid(5,5,Array(25).fill(0)),
    { targetLevel: 2, buildup: 0 });
  for (let i=0;i<15;i++) sim.step(5);
  sim.setLevel(-1);
  for (let i=0;i<60;i++) { sim.step(5); check(sim); }
  assert.equal(sim.water[0], 0);
  assert.ok(sim.stats.sourceRemoved > 0);
  sim.reset(1,'ocean');
  assert.equal(sim.stats.steps,0); assert.equal(sim.stats.elapsed,0);
  assert.equal(sim.stats.sourceAdded,0); assert.equal(sim.stats.sourceRemoved,0);
  assert.equal(sim.depth[0],1); check(sim);
});

test('lake source fills in-domain neighbour and never floods above the dry sill', () => {
  const e = Array(25).fill(0); e[12]=2; e[13]=6;
  const mask=Array(25).fill(1); mask[12]=0;
  const sim=createSimulation(grid(5,5,e,mask),{mode:'lake',targetLevel:4,buildup:0});
  assert.equal(sim.water[12],0); assert.equal(sim.water[11],4); assert.equal(sim.water[13],0);
  for(let i=0;i<30;i++){sim.step(3);check(sim);}
  assert.ok(sim.water[6]>0);
  sim.setLevel(1);
  for(let i=0;i<40;i++){sim.step(3);check(sim);}
  assert.ok(sim.stats.sourceRemoved > 0);
  assert.ok(sim.water[11] <= 2 + 1e-9);
});

test('dry high ridge is an actual barrier; basin behind it remains dry until overtopped', () => {
  const e=Array(49).fill(10), m=Array(49).fill(1);
  for(let y=1;y<6;y++) for(let x=1;x<6;x++)e[y*7+x]=0;
  // Closed ring around the basin, only west-side source reservoir.
  for(let y=1;y<6;y++){e[y*7+1]=5;e[y*7+5]=5;}
  for(let x=1;x<6;x++){e[7+x]=5;e[35+x]=5;}
  e[21]=0;m[21]=0;
  const sim=createSimulation(grid(7,7,e,m),{mode:'lake',targetLevel:4,buildup:0});
  for(let i=0;i<25;i++){sim.step(5);check(sim);}
  assert.equal(sim.water[24],0);
  sim.setLevel(8);
  for(let i=0;i<50;i++){sim.step(5);check(sim);}
  assert.ok(sim.water[24]>0,'water must flow across the crest into the basin');
});

test('extreme receiver capacity and many competing flows remain bounded and conservative', () => {
  const e=Array(25).fill(0); e[12]=-100;
  const sim=createSimulation(grid(5,5,e),{targetLevel:20,buildup:0,maxDepth:0.5,exchange:10});
  for(let i=0;i<30;i++){sim.step(10);check(sim);assert.ok(sim.water.every(h=>h<=0.5));}
  assert.ok(sim.water[12]>0);
  assert.equal(sim.stats.boundaryOut,0,'no imaginary overflow caused by clipping');
});

test('boundary rise/fall follows actual integrated dt, including substep cap', () => {
  const sim=createSimulation(grid(5,5,Array(25).fill(0)),{targetLevel:0,maxDt:1,maxSubsteps:2});
  sim.setTarget(10);
  const elapsed=sim.step(3600,3.6); 
  assert.ok(elapsed<=2&&elapsed>0);
  assert.ok(Math.abs(sim.sea.level - elapsed/1000)<1e-12);
  sim.setTarget(-10);
  const down=sim.step(3600,3.6);
  assert.ok(Math.abs(sim.sea.level - (elapsed-down)/1000)<1e-12);
  assert.equal(sim.step(0,3.6),0);
  check(sim);
});

