'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.resolve(__dirname,'../HiveTerra');
const manifest=require('../HiveTerra/data/globe/manifest.json');

test('globe browser controller uses local data and usable Canvas fallback, selects Illinois Beach',async()=>{
  const els=new Map(),alerts=[];let draws=0;
  const listeners={};
  const ctx={createImageData:(w,h)=>({width:w,height:h,data:new Uint8ClampedArray(w*h*4)}),
    putImageData(){draws++;},setTransform(){},clearRect(){},beginPath(){},arc(){},fill(){},
    stroke(){},moveTo(){},lineTo(){},measureText(t){return {width:t.length*7};},strokeText(){},fillText(){}};
  function get(id){
    if(!els.has(id))els.set(id,{hidden:false,textContent:'',width:320,height:240,handlers:{},
      getContext(type){return type==='2d'?ctx:null;},
      addEventListener(name,cb){this.handlers[name]=cb;},
      getBoundingClientRect(){return {left:0,top:0,width:320,height:240};},
      setPointerCapture(){},
      dispatch(name,event={}){this.handlers[name](event);}});
    return els.get(id);
  }
  const sandbox={document:{getElementById:get},devicePixelRatio:1,Map,
    requestAnimationFrame:cb=>setTimeout(cb,0),addEventListener:(name,cb)=>{listeners[name]=cb;},
    fetch:async url=>({ok:true,json:async()=>manifest,arrayBuffer:async()=>{
      const bytes=fs.readFileSync(path.join(root,url));return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
    }}),console:{error:e=>alerts.push(e)}};
  sandbox.window=sandbox;vm.createContext(sandbox);
  for(const name of ['globe-core.js','globe-render.js','globe.js'])vm.runInContext(fs.readFileSync(path.join(root,name),'utf8'),sandbox,{filename:name});
  for(let i=0;i<100&&!draws;i++)await new Promise(r=>setTimeout(r,10));
  assert.ok(draws>0,'fallback painted the actual globe');
  assert.match(get('rendererStatus').textContent,/Canvas2D fallback/);
  assert.equal(get('globeLoading').hidden,true);
  get('focusRegion').dispatch('click');
  await new Promise(r=>setTimeout(r,150));
  assert.match(get('selectionReadout').textContent,/Illinois Beach/);
  assert.match(get('regionStatus').textContent,/20 m/);
  assert.match(get('zoomReadout').textContent,/3.5/);
  get('resetView').dispatch('click');
  get('selectCenter').dispatch('click');
  await new Promise(r=>setTimeout(r,100));
  assert.match(get('regionStatus').textContent,/No local simulation/);
  assert.deepEqual(alerts,[]);
});
