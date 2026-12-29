import test from 'node:test';
import assert from 'node:assert/strict';
import {PRESETS,renderSize,makeGrid,advance,camera} from '../src/ocean-math.mjs';
test('quality profiles constrain render pixel count independently of wave-field dimensions',()=>{
  for(const p of Object.values(PRESETS)){
    const [w,h]=renderSize(5120,2880,3,p);assert(w*h<=p.pixels);assert((p.resolution&(p.resolution-1))===0);
  }
});
test('indexed mesh has complete triangles and valid shared edge indices',()=>{
  for(const p of Object.values(PRESETS)){
    const a=makeGrid(p.grid);assert.equal(a.length,p.grid*p.grid*6);assert(Math.max(...a.slice(-6))<(p.grid+1)**2);
    assert.equal(a[0],0);
  }
  assert.throws(()=>makeGrid(0));
});
test('absolute clock pauses and caps long frame stalls',()=>{
  assert.equal(advance(12,9,1,true),12);assert.equal(advance(0,1,2,false),.1);assert.equal(advance(1,-1,1,false),1);
});
test('camera basis is orthonormal at several orientations',()=>{
  const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0);
  for(const yaw of [-3,0,2])for(const pitch of [.03,.2,1.2]){
    const {forward,right,up}=camera(yaw,pitch,13);
    for(const v of [forward,right,up])assert(Math.abs(dot(v,v)-1)<1e-12);
    for(const [a,b] of [[forward,right],[forward,up],[right,up]])assert(Math.abs(dot(a,b))<1e-12);
  }
});
