/* Browser controller: local data only; no global hydrodynamics. */
(function(){
  'use strict';
  var core=window.HiveTerraGlobe,render=window.HiveTerraGlobeRender;
  var $=function(id){return document.getElementById(id);};
  var stage=$('globeStage'),gpu=$('globeGPU'),cpu=$('globeCPU'),marker=$('globeMarkers');
  var overlay=marker.getContext('2d'),values=null,texture=null,renderer=null;
  var v=core.view(22,-40,1),selected=null,frame=0,usingCPU=false,loading=false;
  var pointers=new Map(),gestureMoved=false,downAt=null;
  function size(){var r=stage.getBoundingClientRect();return {w:Math.max(1,r.width),h:Math.max(1,r.height)};}
  function dimension(canvas,w,h){if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}}
  function fit(){
    var s=size(),ratio=usingCPU?Math.min(1,480/Math.max(s.w,s.h)):Math.min(1.5,window.devicePixelRatio||1);
    var c=usingCPU?cpu:gpu;
    dimension(c,Math.max(1,Math.round(s.w*ratio)),Math.max(1,Math.round(s.h*ratio)));
    var overlayRatio=Math.min(1.5,window.devicePixelRatio||1);
    dimension(marker,Math.max(1,Math.round(s.w*overlayRatio)),Math.max(1,Math.round(s.h*overlayRatio)));
    return s;
  }
  function fallback(){
    usingCPU=true;gpu.hidden=true;cpu.hidden=false;
    renderer=render.canvasRenderer(core,cpu,texture);
    $('rendererStatus').textContent='Canvas2D fallback · local GEBCO data';
  }
  function markers(s){
    if(!overlay)return;
    overlay.setTransform(marker.width/s.w,0,0,marker.height/s.h,0,0);
    overlay.clearRect(0,0,s.w,s.h);
    function ring(p,color,label){
      if(!p.visible||p.x<0||p.x>s.w||p.y<0||p.y>s.h)return;
      overlay.beginPath();overlay.arc(p.x,p.y,8,0,2*Math.PI);
      overlay.fillStyle='rgba(5,15,25,.8)';overlay.fill();overlay.lineWidth=2;overlay.strokeStyle=color;overlay.stroke();
      overlay.beginPath();overlay.arc(p.x,p.y,3,0,2*Math.PI);overlay.fillStyle=color;overlay.fill();
      if(label){
        overlay.font='12px system-ui, sans-serif';overlay.textBaseline='middle';
        var width=overlay.measureText(label).width;
        var x=p.x+13;if(x+width>s.w-6)x=p.x-13-width;
        overlay.lineWidth=4;overlay.strokeStyle='#081522';overlay.strokeText(label,x,p.y-1);overlay.fillStyle='#edfaff';overlay.fillText(label,x,p.y-1);
      }
    }
    var region=core.project(core.REGION.lat,core.REGION.lon,v,s.w,s.h);
    ring(region,'#ffd27f','Illinois Beach');
    if(selected&&!selected.region)ring(core.project(selected.lat,selected.lon,v,s.w,s.h),'#81e8ff','');
    // Centre reticle, useful with keyboard and the Select centre button.
    overlay.strokeStyle='rgba(255,255,255,.45)';overlay.lineWidth=1;
    overlay.beginPath();overlay.moveTo(s.w/2-5,s.h/2);overlay.lineTo(s.w/2+5,s.h/2);
    overlay.moveTo(s.w/2,s.h/2-5);overlay.lineTo(s.w/2,s.h/2+5);overlay.stroke();
  }
  function coords(lat,lon){
    return Math.abs(lat).toFixed(2)+'° '+(lat>=0?'N':'S')+' · '+Math.abs(lon).toFixed(2)+'° '+(lon>=0?'E':'W');
  }
  function paint(){
    frame=0;if(!renderer)return;
    var s=fit();
    try{renderer.draw(v);}catch(err){
      if(!usingCPU){fallback();s=fit();renderer.draw(v);}else{showFailure(err);return;}
    }
    markers(s);
    $('centerReadout').textContent='Centre: '+coords(v.lat,v.lon);
    $('zoomReadout').textContent=v.zoom.toFixed(1)+'×';
  }
  function redraw(){if(!frame)frame=requestAnimationFrame(paint);}
  function change(next){v=next;redraw();}
  function selectPoint(lat,lon,region){
    selected={lat:lat,lon:lon,region:!!region};
    var sample=core.sample(values,lat,lon);
    $('selectionReadout').textContent=(region?core.REGION.name+' · ':'')+coords(lat,lon);
    $('elevationReadout').textContent=sample.meters.toLocaleString()+' m';
    $('regionStatus').textContent=region?'Local 20 m NOAA/USACE dataset available. Globe sample uses its own coarser reference.':
      'No local simulation grid selected here. Only Illinois Beach is currently available.';
    redraw();
  }
  function selectAt(x,y){
    if(!values)return;
    var s=size(),region=core.project(core.REGION.lat,core.REGION.lon,v,s.w,s.h);
    if(region.visible&&Math.hypot(region.x-x,region.y-y)<22){
      selectPoint(core.REGION.lat,core.REGION.lon,true);return;
    }
    var p=core.pick(x,y,v,s.w,s.h);
    if(p)selectPoint(p.lat,p.lon,false);
  }
  function relative(e){var r=stage.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
  function onDown(e){
    if(!values||e.button>0)return;
    var p=relative(e);if(!pointers.size){gestureMoved=false;downAt=p;}else gestureMoved=true;
    pointers.set(e.pointerId,p);
    if(stage.setPointerCapture)stage.setPointerCapture(e.pointerId);
  }
  function onMove(e){
    if(!pointers.has(e.pointerId))return;
    var old=pointers.get(e.pointerId),p=relative(e),s=size(),previous=Array.from(pointers.values());
    pointers.set(e.pointerId,p);
    if(downAt&&Math.hypot(p.x-downAt.x,p.y-downAt.y)>4)gestureMoved=true;
    if(pointers.size===1){
      if(gestureMoved)change(core.orbit(v,p.x-old.x,p.y-old.y,s.w,s.h));
    }else if(pointers.size===2){
      var next=Array.from(pointers.values());
      var d0=Math.hypot(previous[0].x-previous[1].x,previous[0].y-previous[1].y);
      var d1=Math.hypot(next[0].x-next[1].x,next[0].y-next[1].y);
      if(d0>4&&d1>4)change(core.view(v.lat,v.lon,v.zoom*d1/d0));
      gestureMoved=true;
    }
  }
  function onUp(e){
    if(!pointers.has(e.pointerId))return;
    var p=relative(e),single=pointers.size===1;
    pointers.delete(e.pointerId);
    if(single&&!gestureMoved&&e.type==='pointerup')selectAt(p.x,p.y);
    if(!pointers.size)downAt=null;
  }
  function zoom(mult){change(core.view(v.lat,v.lon,v.zoom*mult));}
  stage.addEventListener('pointerdown',onDown);
  stage.addEventListener('pointermove',onMove);
  stage.addEventListener('pointerup',onUp);
  stage.addEventListener('pointercancel',onUp);
  stage.addEventListener('lostpointercapture',onUp);
  stage.addEventListener('wheel',function(e){if(!values)return;e.preventDefault();zoom(Math.exp(-core.clamp(e.deltaY,-200,200)*0.002));},{passive:false});
  stage.addEventListener('keydown',function(e){
    if(!values)return;
    var handled=true;
    if(e.key==='ArrowLeft')change(core.view(v.lat,v.lon-8/v.zoom,v.zoom));
    else if(e.key==='ArrowRight')change(core.view(v.lat,v.lon+8/v.zoom,v.zoom));
    else if(e.key==='ArrowUp')change(core.view(v.lat+8/v.zoom,v.lon,v.zoom));
    else if(e.key==='ArrowDown')change(core.view(v.lat-8/v.zoom,v.lon,v.zoom));
    else if(e.key==='+'||e.key==='=')zoom(1.24);
    else if(e.key==='-')zoom(1/1.24);
    else if(e.key==='Enter'||e.key===' '){var s=size();selectAt(s.w/2,s.h/2);}
    else handled=false;
    if(handled)e.preventDefault();
  });
  $('zoomIn').addEventListener('click',function(){zoom(1.4);});
  $('zoomOut').addEventListener('click',function(){zoom(1/1.4);});
  $('resetView').addEventListener('click',function(){change(core.view(22,-40,1));});
  $('selectCenter').addEventListener('click',function(){var s=size();selectAt(s.w/2,s.h/2);});
  $('focusRegion').addEventListener('click',function(){
    if(!values)return;
    change(core.view(core.REGION.lat,core.REGION.lon,3.5));selectPoint(core.REGION.lat,core.REGION.lon,true);
  });
  window.addEventListener('resize',redraw);
  if(window.ResizeObserver)new ResizeObserver(redraw).observe(stage);
  gpu.addEventListener('webglcontextlost',function(e){
    e.preventDefault();if(texture&&!usingCPU){fallback();redraw();}
  });
  function showFailure(err){
    $('rendererStatus').textContent='Globe unavailable';
    $('globeLoading').hidden=false;$('globeLoading').textContent='Could not load or render the globe. '+err.message;
    $('retryGlobe').hidden=false;
  }
  function verifySHA(buffer,expected){
    if(!window.crypto||!window.crypto.subtle)return Promise.resolve();
    return window.crypto.subtle.digest('SHA-256',buffer).then(function(hash){
      var actual=Array.from(new Uint8Array(hash)).map(function(x){return x.toString(16).padStart(2,'0');}).join('');
      if(actual!==expected)throw Error('Globe data checksum mismatch.');
    });
  }
  function fetchOK(url){return fetch(url).then(function(r){if(!r.ok)throw Error('HTTP '+r.status);return r;});}
  function load(){
    if(loading)return;loading=true;
    $('retryGlobe').hidden=true;$('globeLoading').hidden=false;
    $('globeLoading').textContent='Loading 259,200 GEBCO samples…';
    $('rendererStatus').textContent='Loading local data…';
    fetchOK('data/globe/manifest.json').then(function(r){return r.json();}).then(function(m){
      core.validateManifest(m);
      return Promise.all(m.chunks.map(function(c){
        return fetchOK('data/globe/'+c.file).then(function(r){return r.arrayBuffer();}).then(function(b){
          if(b.byteLength!==c.bytes)throw Error('Truncated globe chunk.');
          return verifySHA(b,c.sha256).then(function(){return b;});
        });
      })).then(function(buffers){return {manifest:m,values:core.decode(m,buffers)};});
    }).then(function(data){
      values=data.values;texture=core.texture(values);
      try{renderer=render.webglRenderer(core,gpu,texture);usingCPU=false;gpu.hidden=false;cpu.hidden=true;}
      catch(err){fallback();}
      $('rendererStatus').textContent=renderer.name+' · local GEBCO data';
      $('globalProvenance').textContent=data.manifest.citation+' (DOI '+data.manifest.doi+'). 259,200 point samples; ice-surface edition, not a global water-flow model.';
      $('globeLoading').hidden=true;loading=false;redraw();
    }).catch(function(err){loading=false;showFailure(err);});
  }
  $('retryGlobe').addEventListener('click',load);
  load();
}());
