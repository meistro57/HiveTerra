import * as THREE from 'three';
import {OrbitControls} from 'three/addons/controls/OrbitControls.js';
import {relief,makeWaterArrays,updateWater,budget,DATUM} from './model.mjs';
import waterVertex from './water.vert';
import waterFragment from './water.frag';

const $=id=>document.getElementById(id);
const host=$('viewport'), canvas=$('scene');
const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
let renderer,scene,camera,controls,land,water,group,light,ambient,grid,sim,wet,waterGeometry;
let raf=0,running=false,disposed=false,viewWet=true,dirty=true,waterDirty=true,visualTime=0,last=0,lastDraw=0,frameCount=0;
let pixelRatio=1;
const materials=[], geometries=[], textures=[];
function status(t,kind='info'){$('status').textContent=t;$('status').dataset.kind=kind;}
function fail(e){
  if(disposed)return;
  status(e?.message||String(e),'error');$('error').hidden=false;$('loading').hidden=true;dispose();
}
function dispose(){
  if(disposed)return;disposed=true;cancelAnimationFrame(raf);
  controls?.dispose();for(const g of geometries)g.dispose();for(const m of materials)m.dispose();for(const t of textures)t.dispose();renderer?.dispose();
}
const mat=m=>{materials.push(m);return m;};
const geo=g=>{geometries.push(g);return g;};
function terrainMaterial(){
  // Decorative procedural relief tint, not satellite imagery or land-cover data.
  const n=128,a=new Uint8Array(n*n*4);
  let seed=18375;
  for(let i=0;i<n*n;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    const x=i%n,y=Math.floor(i/n);
    const organic=(Math.sin(x*.19+Math.cos(y*.13)*2)+Math.cos(y*.21+Math.sin(x*.12)*1.6)+Math.sin((x+y)*.09))/3;
    const v=Math.max(155,Math.min(255,220+organic*24+((seed>>>24)/255-.5)*21));
    a.set([v,v,v,255],i*4);
  }
  const t=new THREE.DataTexture(a,n,n,THREE.RGBAFormat);
  t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(12,10);
  t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.generateMipmaps=true;t.needsUpdate=true;textures.push(t);
  return mat(new THREE.MeshStandardMaterial({vertexColors:true,map:t,roughness:.94,metalness:0,side:THREE.DoubleSide}));
}
function tint(height){
  const col=new THREE.Color();
  if(height<-.25) {
    const t=THREE.MathUtils.clamp((height+6)/6,0,1);
    return col.lerpColors(new THREE.Color('#354b42'),new THREE.Color('#bdad83'),t);
  }
  const t=THREE.MathUtils.smoothstep(height,.65,4.2);
  return col.lerpColors(new THREE.Color('#b7a072'),new THREE.Color('#435d32'),t);
}
function createLand(){
  const r=relief(grid);
  const g=geo(new THREE.BufferGeometry());
  g.setAttribute('position',new THREE.BufferAttribute(r.positions,3));
  g.setAttribute('uv',new THREE.BufferAttribute(r.uv,2));
  g.setIndex(new THREE.BufferAttribute(r.indices,1));g.computeVertexNormals();
  const colors=new Float32Array(grid.cells.length*3);
  for(let i=0;i<grid.cells.length;i++){const c=tint(grid.elevation[i]-DATUM);c.toArray(colors,i*3);}
  g.setAttribute('color',new THREE.BufferAttribute(colors,3));
  land=new THREE.Mesh(g,terrainMaterial());group.add(land);
  // Cutaway side skirts: use only valid perimeter samples; no terrain is extrapolated.
  const walls=[];
  const edges=[];
  for(let x=0;x<grid.cols-1;x++){edges.push([x,x+1]);const y=(grid.rows-1)*grid.cols;edges.push([y+x+1,y+x]);}
  for(let y=0;y<grid.rows-1;y++){edges.push([(y+1)*grid.cols,y*grid.cols]);edges.push([y*grid.cols+grid.cols-1,(y+1)*grid.cols+grid.cols-1]);}
  const bottom=grid.min-DATUM-1.5;
  for(const [a,b] of edges){
    if(!grid.cells[a]||!grid.cells[b])continue;
    const u=r.positions.slice(a*3,a*3+3),v=r.positions.slice(b*3,b*3+3);
    walls.push(...u,...v,v[0],bottom,v[2],...u,v[0],bottom,v[2],u[0],bottom,u[2]);
  }
  const wg=geo(new THREE.BufferGeometry());wg.setAttribute('position',new THREE.Float32BufferAttribute(walls,3));wg.computeVertexNormals();
  group.add(new THREE.Mesh(wg,mat(new THREE.MeshStandardMaterial({color:'#6c5b42',roughness:1,side:THREE.DoubleSide}))));
  // Exhibition base, clearly distinct from survey geometry.
  const slab=new THREE.Mesh(geo(new THREE.BoxGeometry(grid.cols*grid.cellSize+18,8,grid.rows*grid.cellSize+18)),mat(new THREE.MeshStandardMaterial({color:'#213c42',roughness:.7,metalness:.12})));
  slab.position.y=bottom-5;group.add(slab);
  wet=makeWaterArrays(grid.cells.length);
  waterGeometry=geo(new THREE.BufferGeometry());
  for(const [key,name,item] of [['position','position',3],['depth','cellDepth',1],['local','cellUV',2],['edges','shoreEdges',4]]){
    const attr=new THREE.BufferAttribute(wet[key],item);attr.setUsage(THREE.DynamicDrawUsage);waterGeometry.setAttribute(name,attr);
  }
  waterGeometry.setDrawRange(0,0);
  const shader=mat(new THREE.ShaderMaterial({uniforms:{time:{value:0},sunAngle:{value:.55},sunAzimuth:{value:-2},clarity:{value:1}},vertexShader:waterVertex,fragmentShader:waterFragment,side:THREE.DoubleSide}));
  water=new THREE.Mesh(waterGeometry,shader);water.frustumCulled=false;group.add(water);
}
function refreshWater(){
  updateWater(grid,sim,wet);
  waterGeometry.setDrawRange(0,wet.count);
  for(const attr of Object.values(waterGeometry.attributes))attr.needsUpdate=true;
  $('wet').textContent=(wet.count/6).toLocaleString();
  $('boundary').textContent=sim.sea.level.toFixed(2)+' m';
  $('delta').textContent=(sim.sea.level-DATUM>=0?'+':'')+(sim.sea.level-DATUM).toFixed(2)+' m';
  $('elapsed').textContent=(sim.stats.elapsed/3600).toFixed(3)+' h';
  $('volume').textContent=Math.round(sim.totalVolume()).toLocaleString()+' m³';
  $('residual').textContent=sim.massBalance().toExponential(1)+' m³';
  waterDirty=false;
}
function initScene(){
  renderer=new THREE.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'high-performance'});
  renderer.setClearColor(0x000000,0);renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;renderer.toneMappingExposure=1.0;
  scene=new THREE.Scene();
  camera=new THREE.PerspectiveCamera(40,1,1,10000);
  camera.position.set(1100,900,1240);
  controls=new OrbitControls(camera,canvas);controls.target.set(0,-37,0);controls.enableDamping=!reduce;controls.dampingFactor=.08;controls.minDistance=160;controls.maxDistance=3400;controls.maxPolarAngle=Math.PI*.49;controls.enablePan=true;
  controls.update();controls.saveState();controls.addEventListener('change',()=>{dirty=true;});
  controls.listenToKeyEvents(canvas);
  ambient=new THREE.HemisphereLight('#c5e6fa','#554d39',1.8);scene.add(ambient);
  light=new THREE.DirectionalLight('#ffe1b1',2.3);scene.add(light);
  group=new THREE.Group();scene.add(group);
  createLand();setScale();setSun();resize();
}
function setScale(){const s=Number($('exaggeration').value);if(group)group.scale.y=s;$('scaleValue').textContent=s+'×';dirty=true;}
function setSun(){
  const angle=Number($('sun').value);
  if(light)light.position.set(Math.cos(-2)*Math.cos(angle)*1000,Math.sin(angle)*1000,Math.sin(-2)*Math.cos(angle)*1000);
  if(water)water.material.uniforms.sunAngle.value=angle;
  dirty=true;
}
function resize(){
  if(!renderer)return;
  const r=host.getBoundingClientRect(),w=Math.max(1,r.width),h=Math.max(1,r.height);
  pixelRatio=budget(w,h,devicePixelRatio,$('quality').value);renderer.setPixelRatio(pixelRatio);renderer.setSize(w,h,false);camera.aspect=w/h;camera.fov=THREE.MathUtils.radToDeg(2*Math.atan(Math.tan(THREE.MathUtils.degToRad(20))*Math.max(1,1.22/camera.aspect)));camera.updateProjectionMatrix();dirty=true;
}
function frame(now){
  if(disposed)return;raf=requestAnimationFrame(frame);
  const dt=last?Math.min(.05,(now-last)/1000):0;last=now;
  if(document.hidden)return;
  if(running){
    sim.setTarget(Number($('target').value),'lake');
    if(sim.step(Math.min(dt*Number($('playback').value),30),Number($('rate').value))>0)waterDirty=true;
  }
  if(!reduce&&viewWet){visualTime+=dt;water.material.uniforms.time.value=visualTime;dirty=true;}
  controls.update();
  const minInterval=$('quality').value==='pocket'?1000/30:1000/60;
  if(now-lastDraw<minInterval-1||(!dirty&&!waterDirty))return;
  try{
    if(waterDirty)refreshWater();
    renderer.render(scene,camera);lastDraw=now;dirty=false;document.body.dataset.frames=String(++frameCount);
  }catch(e){fail(e);}
}
function toggleRun(on){running=on;$('run').textContent=on?'Pause':'Run';$('run').setAttribute('aria-pressed',String(on));}
function setTargetLabel(){$('targetValue').textContent=Number($('target').value).toFixed(1)+' m';}
function resetDatum(){toggleRun(false);$('target').value=DATUM;setTargetLabel();sim.reset(DATUM,'lake');waterDirty=true;}
async function load(){
  const r=await fetch('../data/lake-michigan-illinois-beach.json');if(!r.ok)throw Error('Measured terrain file unavailable: '+r.status);
  grid=HiveTerraTerrain.parse(await r.json(),'Illinois Beach',HiveTerraSolver);
  sim=HiveTerraSolver.createSimulation(grid.solverInput,{cellSize:grid.cellSize,mode:'lake',targetLevel:DATUM,minDepth:1e-4,maxDepth:400,maxDt:10,maxSubsteps:20,exchange:.05,buildup:.05});
  sim.reset(DATUM,'lake');initScene();refreshWater();
  $('loading').hidden=true;status('WebGL2 · measured 20 m grid');$('source').href=grid.provenance.metadataURL;
  document.body.dataset.backend='webgl2';
  raf=requestAnimationFrame(frame);
}
$('quality').value=matchMedia('(max-width: 720px)').matches?'pocket':'balanced';
$('run').onclick=()=>{if(sim)toggleRun(!running);};
$('reset').onclick=()=>{if(sim)resetDatum();};
$('initialize').onclick=()=>{if(!sim)return;toggleRun(false);sim.reset(Number($('target').value),'lake');waterDirty=true;};
$('target').oninput=setTargetLabel;
$('rate').oninput=()=>{$('rateValue').textContent=Number($('rate').value).toFixed(1);};
$('playback').oninput=()=>{$('playbackValue').textContent=Number($('playback').value).toLocaleString()+'×';};
$('exaggeration').onchange=setScale;$('sun').oninput=setSun;
$('quality').onchange=resize;
$('home').onclick=()=>{controls?.reset();dirty=true;};
$('coast').onclick=()=>{if(!controls)return;camera.position.set(280,110,150);controls.target.set(-150,10,-65);controls.update();dirty=true;};
$('bathymetry').onclick=()=>{viewWet=!viewWet;if(water)water.visible=viewWet;$('bathymetry').textContent=viewWet?'Reveal lakebed':'Restore water';$('bathymetry').setAttribute('aria-pressed',String(!viewWet));dirty=true;};
canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();fail(Error('Graphics context lost. Reload or use the map view.'));});
new ResizeObserver(()=>resize()).observe(host);
window.addEventListener('pagehide',dispose,{once:true});
load().catch(fail);
