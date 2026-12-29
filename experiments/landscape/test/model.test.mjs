import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {center,relief,makeWaterArrays,updateWater,depthAt,budget,DATUM} from '../src/model.mjs';
const require=createRequire(import.meta.url);
const Solver=require('../../../HiveTerra/solver.js');
const Terrain=require('../../../HiveTerra/terrain.js');
const raw=JSON.parse(readFileSync(new URL('../../../HiveTerra/data/lake-michigan-illinois-beach.json',import.meta.url),'utf8'));
const grid=Terrain.parse(raw,'Illinois Beach',Solver);
function simulation(level=DATUM){const s=Solver.createSimulation(grid.solverInput,{mode:'lake',targetLevel:level});s.reset(level,'lake');return s;}
test('measured heights and coordinates are unchanged and no-data triangles excluded',()=>{
  const g=relief(grid);
  assert.equal(g.positions.length,grid.cols*grid.rows*3);
  for(let i=0;i<grid.cells.length;i++)if(grid.cells[i]){assert(Math.abs(g.positions[i*3+1]-(grid.elevation[i]-DATUM))<1e-5);assert.deepEqual([g.positions[i*3],g.positions[i*3+2]],center(grid,i));}
  for(const i of g.indices)assert.notEqual(grid.cells[i],0);
});
test('water geometry includes only actual solver wet or prescribed wet reservoir cells',()=>{
  const s=simulation(),initial=s.totalVolume(),copy=Array.from(s.water);
  const a=updateWater(grid,s,makeWaterArrays(grid.cells.length));
  const expected=Array.from(grid.cells.keys()).filter(i=>depthAt(grid,s,i)>1e-4);
  assert.equal(a.count,expected.length*6);
  assert.deepEqual(Array.from(a.cells.slice(0,a.count/6)),expected);
  for(let j=0;j<expected.length;j++){
    const i=expected[j],h=grid.elevation[i]+depthAt(grid,s,i)-DATUM+.025;
    assert(Math.abs(a.position[j*18+1]-h)<1e-5);
  }
  assert.equal(s.totalVolume(),initial);assert.deepEqual(Array.from(s.water),copy);
});
test('connected-level scenario changes water geometry, reset restores data without mutating terrain',()=>{
  const elev=Array.from(grid.elevation),s=simulation(),a=makeWaterArrays(grid.cells.length);updateWater(grid,s,a);
  const baseline=a.count;
  s.reset(179,'lake');updateWater(grid,s,a);assert(a.count>baseline);
  s.reset(DATUM,'lake');updateWater(grid,s,a);assert.equal(a.count,baseline);assert.deepEqual(Array.from(grid.elevation),elev);
});
test('no-data and world boundary do not create fake shore foam edges',()=>{
  const g={cols:2,rows:2,cellSize:20,elevation:[175,178,177,175],cells:[1,1,0,2]};
  const s={water:[1,0,0,0],sea:{level:176}};
  const a=updateWater(g,s,makeWaterArrays(4));assert.equal(a.count,12);
  assert.deepEqual(Array.from(a.edges.slice(0,4)),[0,1,0,0]);
});
test('pixel caps bound screen costs independently of simulation',()=>{
  for(const [q,cap] of [['pocket',600000],['balanced',1250000],['cinematic',2500000]]){let d=budget(5120,2880,3,q);assert(5120*2880*d*d<=cap+1);}
});
