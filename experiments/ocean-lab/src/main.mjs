import {luma} from '@luma.gl/core';
import {webgpuAdapter} from '@luma.gl/core/webgpu';
import {SpectralOceanSimulation,getSpectralOceanSimulationSupport} from '@luma.gl/graph/gpu-simulation';
import {PRESETS,PATCH,SEED,renderSize,makeGrid,advance,camera} from './ocean-math.mjs';
import SHADER from './ocean.wgsl';

const $=id=>document.getElementById(id);
const canvas=$('ocean'), status=$('status'), quality=$('quality'), pause=$('pause');
const verify=new URLSearchParams(location.search).get('verify')==='1';
let wrapper,gpu,ctx,format,shader,sky,water,ubo,depth,active,raf=0,stopped=false,ready=false,capturing=false;
let generation=0,busy=false,pendingReset=true,time=0,last=0,yaw=0,pitch=0.20,height=13,paused=verify||matchMedia('(prefers-reduced-motion: reduce)').matches;
let avg=0,frames=0,report=0,dirty=true,configDirty=false,windDirty=false;
const msg=(t,kind='info')=>{status.textContent=t;status.dataset.kind=kind;};
function fail(e){
  if(stopped)return;
  console.error('Ocean Lab:',e);
  msg('WebGPU unavailable or failed: '+(e?.message||String(e)),'error');
  $('failure').hidden=false;dispose();
}
function dispose(){
  if(stopped)return;stopped=true;cancelAnimationFrame(raf);generation++;
  active?.sim.destroy();active?.indices.destroy();depth?.destroy();ubo?.destroy();ctx?.unconfigure();wrapper?.destroy();
  active=null;ready=false;document.body.dataset.backend='unavailable';
}
function setPause(){pause.textContent=verify?'Snapshot':paused?'Play':'Pause';pause.disabled=verify;pause.setAttribute('aria-pressed',String(paused));}
function resize(){
  const p=PRESETS[quality.value]; const [w,h]=renderSize(canvas.clientWidth,canvas.clientHeight,devicePixelRatio||1,p);
  if(canvas.width!==w||canvas.height!==h||!depth){
    canvas.width=w;canvas.height=h;depth?.destroy();
    depth=gpu.createTexture({size:[w,h],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT});
  }
}
async function selectQuality(){
  if(!gpu||stopped)return;
  const token=++generation;busy=true;
  try{
    await gpu.queue.onSubmittedWorkDone();
    if(stopped||token!==generation)return;
    const p=PRESETS[quality.value],wind=Number($('wind').value);
    const options={resolution:p.resolution,patchSize:PATCH,windDirection:[0.86,0.5],windSpeed:wind,amplitude:0.0018,choppiness:1.55,seed:SEED};
    const supported=getSpectralOceanSimulationSupport(wrapper,options);
    if(!supported.supported)throw Error(supported.reason||'Requested GPU field is unsupported');
    let sim,indices;
    try{
      sim=new SpectralOceanSimulation(wrapper,options);
      const data=makeGrid(p.grid);
      indices=gpu.createBuffer({size:data.byteLength,usage:GPUBufferUsage.INDEX|GPUBufferUsage.COPY_DST});
      gpu.queue.writeBuffer(indices,0,data);
      const bind=gpu.createBindGroup({layout:water.getBindGroupLayout(0),entries:[
        {binding:0,resource:{buffer:ubo}},
        {binding:1,resource:{buffer:sim.outputs.displacementBuffer.handle}},
        {binding:2,resource:{buffer:sim.outputs.normalFoamBuffer.handle}}
      ]});
      active?.sim.destroy();active?.indices.destroy();
      active={sim,indices,bind,count:data.length,profile:p};
      pendingReset=true;dirty=true;ready=true;
      msg('WebGPU • '+p.resolution+' × '+p.resolution+' spectral field');
      document.body.dataset.backend='webgpu';
    }catch(err){sim?.destroy();indices?.destroy();throw err;}
  }catch(err){fail(err);}
  finally{if(token===generation)busy=false;}
}
async function boot(){
  if(!navigator.gpu){msg('WebGPU is not available in this browser.','error');$('failure').hidden=false;return;}
  wrapper=await luma.createDevice({type:'webgpu',adapters:[webgpuAdapter],createCanvasContext:false,onError:e=>fail(e)});
  if(stopped){wrapper.destroy();return;}
  gpu=wrapper.handle; gpu.lost.then(info=>{if(!stopped)fail(Error(info.message||'GPU device lost'));});
  format=verify?'rgba8unorm':navigator.gpu.getPreferredCanvasFormat();
  if(!verify){
    ctx=canvas.getContext('webgpu');
    if(!ctx)throw Error('WebGPU canvas context not available');
    ctx.configure({device:gpu,format,alphaMode:'opaque'});
  }
  shader=gpu.createShaderModule({code:SHADER,label:'HiveTerra offshore presentation'});
  const errors=(await shader.getCompilationInfo()).messages.filter(m=>m.type==='error');
  if(errors.length)throw Error(errors.map(m=>m.message).join('; '));
  ubo=gpu.createBuffer({size:112,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
  const bindLayout=gpu.createBindGroupLayout({entries:[
    {binding:0,visibility:GPUShaderStage.VERTEX|GPUShaderStage.FRAGMENT,buffer:{type:'uniform'}},
    {binding:1,visibility:GPUShaderStage.VERTEX,buffer:{type:'read-only-storage'}},
    {binding:2,visibility:GPUShaderStage.VERTEX,buffer:{type:'read-only-storage'}}
  ]});
  const layout=gpu.createPipelineLayout({bindGroupLayouts:[bindLayout]});
  const targets=[{format}];
  sky=await gpu.createRenderPipelineAsync({layout,vertex:{module:shader,entryPoint:'skyVertex'},fragment:{module:shader,entryPoint:'skyFragment',targets},depthStencil:{format:'depth24plus',depthWriteEnabled:false,depthCompare:'always'}});
  water=await gpu.createRenderPipelineAsync({layout,vertex:{module:shader,entryPoint:'waterVertex'},fragment:{module:shader,entryPoint:'waterFragment',targets},depthStencil:{format:'depth24plus',depthWriteEnabled:true,depthCompare:'less'},primitive:{topology:'triangle-list',cullMode:'none'}});
  await selectQuality();if(!stopped)raf=requestAnimationFrame(frame);
}
function frame(now){
  if(stopped)return;
  raf=requestAnimationFrame(frame);
  if(busy||!ready){last=now;return;}
  if(capturing)return;
  const dt=last?Math.min(.05,(now-last)/1000):0;
  if(last&&now-last<250){avg=avg?avg*.93+(now-last)*.07:now-last;}
  last=now;
  if(configDirty||windDirty){configDirty=false;windDirty=false;selectQuality();return;}
  if(document.hidden)return;
  if(!paused||dirty||pendingReset){
    try{
      resize();
      const next=advance(time,dt,Number($('speed').value),paused),delta=next-time;time=next;
      const c=camera(yaw,pitch,height),p=active.profile;
      gpu.queue.writeBuffer(ubo,0,new Float32Array([
        ...c.position,0,...c.forward,0,...c.right,0,...c.up,0,
        canvas.width,canvas.height,Math.tan(Math.PI/6),p.resolution,
        PATCH,p.grid,time,Number($('sun').value),
        Number($('exposure').value),Number($('foam').value),.8,0
      ]));
      const encoder=wrapper.createCommandEncoder({id:'offshore-frame'});
      active.sim.encode(encoder,{time,deltaTime:delta,resetFoamHistory:pendingReset});
      const target=verify?gpu.createTexture({size:[canvas.width,canvas.height],format,usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC}):ctx.getCurrentTexture();
      const pass=encoder.handle.beginRenderPass({
        colorAttachments:[{view:target.createView(),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,1]}],
        depthStencilAttachment:{view:depth.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'discard'}
      });
      pass.setBindGroup(0,active.bind);pass.setPipeline(sky);pass.draw(3);
      pass.setPipeline(water);pass.setIndexBuffer(active.indices,'uint32');pass.drawIndexed(active.count,9);pass.end();
      if(verify){
        const w=canvas.width,h=canvas.height,stride=Math.ceil(w*4/256)*256;
        const b=gpu.createBuffer({size:stride*h,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
        encoder.handle.copyTextureToBuffer({texture:target},{buffer:b,bytesPerRow:stride,rowsPerImage:h},[w,h,1]);
        wrapper.submit(encoder.finish());capturing=true;
        b.mapAsync(GPUMapMode.READ).then(()=>{
          const bytes=new Uint8Array(b.getMappedRange());const image=new ImageData(w,h);
          for(let y=0;y<h;y++)image.data.set(bytes.subarray(y*stride,y*stride+w*4),y*w*4);
          if(!stopped){canvas.getContext('2d').putImageData(image,0,0);document.body.dataset.verified='true';document.body.dataset.rendered=String(++frames);msg('WebGPU offscreen verification • '+active.profile.resolution+'²');}
        }).catch(fail).finally(()=>{if(b.mapState==='mapped')b.unmap();b.destroy();target.destroy();capturing=false;});
      }else{wrapper.submit(encoder.finish());capturing=true;gpu.queue.onSubmittedWorkDone().then(()=>{if(!stopped)document.body.dataset.rendered=String(++frames);}).catch(fail).finally(()=>{capturing=false;});}
      pendingReset=false;dirty=false;
    }catch(err){fail(err);return;}
  }
  if(now-report>700){
    $('clock').textContent=time.toFixed(1)+' s';
    $('fps').textContent=paused?'Paused':avg?Math.round(1000/avg)+' browser FPS':'Measuring';
    report=now;
  }
}
quality.value=matchMedia('(max-width: 700px)').matches?'pocket':'balanced';
quality.addEventListener('change',()=>{configDirty=true;dirty=true;});
$('wind').addEventListener('change',()=>{windDirty=true;dirty=true;});
for(const id of ['sun','exposure','foam','speed','wind']){
  $(id).addEventListener('input',()=>{$(id+'Value').textContent=Number($(id).value).toFixed(id==='wind'?0:1);dirty=true;});
}
pause.addEventListener('click',()=>{paused=!paused;dirty=true;setPause();});
$('reset').addEventListener('click',()=>{time=0;pendingReset=true;dirty=true;});
$('home').addEventListener('click',()=>{yaw=0;pitch=.20;height=13;dirty=true;});
setPause();
let pointer=null;
canvas.addEventListener('pointerdown',e=>{pointer={id:e.pointerId,x:e.clientX,y:e.clientY};canvas.setPointerCapture(e.pointerId);});
canvas.addEventListener('pointermove',e=>{if(pointer?.id!==e.pointerId)return;yaw-=(e.clientX-pointer.x)*.005;pitch=Math.max(.03,Math.min(1.2,pitch+(e.clientY-pointer.y)*.005));pointer.x=e.clientX;pointer.y=e.clientY;dirty=true;});
for(const event of ['pointerup','pointercancel','lostpointercapture'])canvas.addEventListener(event,()=>{pointer=null;});
canvas.addEventListener('wheel',e=>{e.preventDefault();height=Math.max(5,Math.min(80,height*Math.exp(e.deltaY*.001)));dirty=true;},{passive:false});
canvas.addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','+','-'].includes(e.key))return;e.preventDefault();if(e.key==='ArrowLeft')yaw-=.1;if(e.key==='ArrowRight')yaw+=.1;if(e.key==='ArrowUp')pitch=Math.max(.03,pitch-.05);if(e.key==='ArrowDown')pitch=Math.min(1.2,pitch+.05);if(e.key==='+')height=Math.max(5,height*.9);if(e.key==='-')height=Math.min(80,height*1.1);dirty=true;});
new ResizeObserver(()=>{dirty=true;}).observe(canvas);
window.addEventListener('pagehide',dispose,{once:true});
boot().catch(fail);
