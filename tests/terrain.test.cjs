'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const terrain = require('../HiveTerra/terrain.js');
const solver = require('../HiveTerra/solver.js');
const sample = require('../HiveTerra/data/lake-michigan-illinois-beach.json');
const clone = x => JSON.parse(JSON.stringify(x));

test('bundled real subset retains verified raster values, provenance, class counts and baseline', () => {
  const g=terrain.parse(sample,'sample',solver);
  assert.equal(g.kind,'measured'); assert.equal(g.cols,60);assert.equal(g.rows,50);
  assert.equal(g.cellSize,20); assert.equal(g.horizontalCRS,'EPSG:6345');
  assert.equal(g.verticalDatum,'EPSG:5609'); assert.equal(g.baseline,176);
  assert.equal(g.missingCount,5); assert.equal(g.reservoirCount,100);
  assert.equal(g.inside.reduce((a,b)=>a+b,0),2895);
  assert.ok(g.min<176 && g.max>176);
  const buf=Buffer.alloc(sample.elevation.length*4);
  const valid=Buffer.alloc(sample.elevation.length);
  sample.elevation.forEach((v,i)=>{buf.writeFloatLE(v===null?0:v,4*i);valid[i]=v===null?0:1;});
  const digest=crypto.createHash('sha256').update(buf).update(valid).digest('hex');
  assert.equal(digest,'d9496095c942224550ba418aa02d05c44c31c5a46a34e326e020118eade43335');
  assert.equal(digest,sample.provenance.subsetSha256);
});
test('v2 rejects mixed datum, missing provenance, wrong no-data/mask and dry reservoir', () => {
  for (const edit of [
    d=>d.verticalDatum='NAVD88',
    d=>d.provenance.sourceVerticalDatum='NAVD88',
    d=>delete d.provenance.sourceURL,
    d=>d.mask=Array(3000).fill(1),
    d=>d.elevation[d.cellType.indexOf(0)]=0,
    d=>d.elevation[d.cellType.indexOf(2)]=176,
    d=>d.cellType=d.cellType.map(c=>c===2?1:c)
  ]) { const d=clone(sample);edit(d);assert.throws(()=>terrain.parse(d,'invalid',solver)); }
});
test('real lake initial connected fill, immutable terrain, rise/fall and no-data exclusion', () => {
  const original=JSON.stringify(sample);
  const g=terrain.parse(sample,'sample',solver);
  const sim=solver.createSimulation(g.solverInput,{mode:'lake',targetLevel:176,buildup:0});
  assert.ok(sim.totalVolume()>0);assert.equal(sim.stats.sourceAdded,0);
  assert.ok(sim.depth.some(v=>v>0));
  sim.setTarget(181);
  for(let i=0;i<100;i++){sim.step(20,25);assert.ok(Math.abs(sim.massBalance())<1e-5);}
  sim.setTarget(174);
  for(let i=0;i<100;i++){sim.step(20,25);assert.ok(Math.abs(sim.massBalance())<1e-5);}
  assert.ok(sim.stats.sourceAdded>0 && sim.stats.sourceRemoved>0);
  for(let i=0;i<sample.cellType.length;i++)if(sample.cellType[i]!==1)assert.equal(sim.water[i],0);
  assert.equal(JSON.stringify(sample),original);
  assert.throws(()=>sim.setTarget(176,'ocean'));
});
test('explicit missing-data barrier cannot feed or transmit water into a depression', () => {
  // Reservoir, blocked column, low inland cell, high ridge and dry edge.
  const data={cols:5,rows:3,cellSize:10,
    elevation:[170,null,170,190,190,170,null,170,190,190,170,null,170,190,190],
    cellType:[2,0,1,1,1,2,0,1,1,1,2,0,1,1,1]};
  const sim=solver.createSimulation(data,{mode:'lake',targetLevel:176,buildup:0});
  for(let i=0;i<20;i++)sim.step(10);
  assert.equal(sim.totalVolume(),0);assert.equal(sim.stats.sourceAdded,0);
  assert.equal(sim.massBalance(),0);
});
test('connected fill does not initialize an isolated below-baseline basin', () => {
  const data={cols:5,rows:3,cellSize:10,
    elevation:[170,170,190,170,190,170,170,190,170,190,170,170,190,170,190],
    cellType:[2,1,1,1,1,2,1,1,1,1,2,1,1,1,1]};
  const sim=solver.createSimulation(data,{mode:'lake',targetLevel:176,buildup:0});
  assert.equal(sim.water[1],6);assert.equal(sim.water[3],0);
  assert.equal(sim.stats.initialVolume,1800);assert.equal(sim.massBalance(),0);
});
