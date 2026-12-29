'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const c=require('../HiveTerra/globe-core.js');
const r=require('../HiveTerra/globe-render.js');
const dir=path.resolve(__dirname,'../HiveTerra/data/globe');
const m=require('../HiveTerra/data/globe/manifest.json');
const buffers=m.chunks.map(x=>fs.readFileSync(path.join(dir,x.file)));
const values=c.decode(m,buffers);

test('official global sample manifest and all 259,200 signed heights match recorded hashes',()=>{
  assert.equal(values.length,259200);assert.equal(m.doi,'10.5285/37c52e96-24ea-67ce-e063-7086abc05f29');
  for(let i=0;i<4;i++)assert.equal(crypto.createHash('sha256').update(buffers[i]).digest('hex'),m.chunks[i].sha256);
  assert.equal(crypto.createHash('sha256').update(Buffer.concat(buffers)).digest('hex'),'3b418a7cacfcfa249237d501704ebc2a02a3088507d8ee9d12749785bff5a88d');
  assert.equal(c.sample(values,0,-140).meters,-4314);assert.equal(c.sample(values,29,87).meters,4560);
  assert.equal(m.min,-10764);assert.equal(m.max,6329);
});
test('invalid metadata, arbitrary chunk paths, missing/invalid bytes reject',()=>{
  for(const change of [d=>d.cols=100,d=>d.lat0=NaN,d=>d.doi='unknown',d=>d.chunks[0].file='../solver.js',d=>d.chunks[1].startRow=0]){
    const d=JSON.parse(JSON.stringify(m));change(d);assert.throws(()=>c.validateManifest(d));
  }
  assert.throws(()=>c.decode(m,buffers.slice(1)),/Missing/);
  assert.throws(()=>c.decode(m,[buffers[0].subarray(1),...buffers.slice(1)]),/Truncated/);
});
test('sphere projection and picking round-trip at several real viewing angles',()=>{
  const angles=[[0,0,22,-40],[42.4306103,-87.8023617,22,-40],[29,87,30,90],[-85,170,-80,179],[2,-179,0,179]];
  for(const [lat,lon,clat,clon] of angles){
    const v=c.view(clat,clon,2);
    const p=c.project(lat,lon,v,800,500);assert.ok(p.visible);
    const actual=c.pick(p.x,p.y,v,800,500);
    assert.ok(Math.abs(actual.lat-lat)<1e-7);
    assert.ok(Math.abs(c.wrap(actual.lon-lon))<1e-7);
  }
  assert.equal(c.pick(0,0,c.view(0,0,1),800,500),null);
  assert.equal(c.project(0,180,c.view(0,0,1),800,500).visible,false);
});
test('antimeridian wrap, polar clamp and orbit zoom bounds',()=>{
  assert.equal(c.wrap(180),-180);assert.equal(c.wrap(-181),179);
  assert.equal(c.sampleIndex(0,-180),c.sampleIndex(0,180));
  assert.equal(c.view(100,400,20).zoom,6);
  assert.equal(c.view(100,400,20).lat,89.9);
  const next=c.orbit(c.view(0,-179,1),100,0,500,500);
  assert.ok(next.lon>0);assert.ok(c.sampleIndex(-90,180)>=0);
  assert.ok(c.sampleIndex(90,180)<values.length);
});
test('actual elevation texture and CPU sphere fallback produce opaque ocean/land pixels',()=>{
  const tex=c.texture(values),w=320,h=240,out=new Uint8ClampedArray(w*h*4);
  assert.equal(tex.length,259200*4);assert.equal(tex[3],255);
  r.cpuPixels(c,tex,c.view(0,-140,1),w,h,out);
  const k=(120*w+160)*4;
  assert.equal(out[k+3],255);assert.ok(out[k+2]>out[k]);
  assert.deepEqual(Array.from(out.slice(0,4)),[7,15,27,255]);
  const ocean=Array.from(out.slice(k,k+4));
  r.cpuPixels(c,tex,c.view(29,87,1),w,h,out);
  assert.notDeepEqual(Array.from(out.slice(k,k+4)),ocean);
});
