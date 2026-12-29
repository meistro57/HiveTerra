/* Browser controller: progressive visible-LOD GEBCO streaming, verified regional
 * coverage boundaries, separate vertical datums, and deterministic globe<->3D handoff.
 * Navigation only; never performs a global flood solve. */
(function(){
  'use strict';
  var core=window.HiveTerraGlobe,render=window.HiveTerraGlobeRender,geo=window.HiveTerraGlobeGeo||null,imagery=window.HiveTerraGlobeImagery||null;
  var $=function(id){return document.getElementById(id);};
  var stage=$('globeStage'),gpu=$('globeGPU'),cpu=$('globeCPU'),marker=$('globeMarkers');
  var overlay=marker.getContext('2d'),values=null,texture=null,renderer=null,manifest=null,streamer=null,imageryStreamer=null,lastImageryPayload=null,imageryDirty=false;
  var visualOpts={layer:imagery?'natural':'elevation',lighting:'daylight',clouds:Boolean(imagery),cloudPhase:0.42,atmosphere:true,starfield:true};
  var handoffParams=geo&&window.location?geo.parseHandoffParams(window.location.search):{};
  var capabilities=geo?geo.probeCapabilities(document,window):{webgl2:false,webgl1:false,canvas2d:true,reducedMotion:false,recommended:'canvas2d'};
  var reducedMotion=Boolean(capabilities.reducedMotion);
  var preferredMode=handoffParams.forceMode==='cpu'?'cpu':'auto';

  var initialView=(handoffParams.isReturn&&handoffParams.lat!==null&&handoffParams.lon!==null)
    ? core.view(handoffParams.lat,handoffParams.lon,handoffParams.zoom||4.6)
    : core.view(22,-40,1);
  var v=initialView,opticalScale=1,selected=null,hoverCoord=null,frame=0,usingCPU=false,loading=false;
  var pointers=new Map(),gestureMoved=false,downAt=null;
  var activeTransition=null,roundTripFrom=handoffParams.isReturn?(handoffParams.from||'landscape'):null;
  var drawCount=0;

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

  function setStatusText(){
    var el=$('rendererStatus');
    if(!el)return;
    var base=renderer?(renderer.name+' · local GEBCO data'):'Loading local data…';
    el.textContent=base;
    if(document.body)document.body.dataset.backend=usingCPU?'canvas2d':'webgl';
  }

  function syncVisualState(forceUpload){
    if(!renderer)return;
    if(renderer.setOptions)renderer.setOptions(visualOpts);
    if(lastImageryPayload&&(forceUpload||imageryDirty)){
      imageryDirty=false;
      if(renderer.setImagery&&lastImageryPayload.atlasCanvas)renderer.setImagery(lastImageryPayload.atlasCanvas);
      if(renderer.setDetailImagery)renderer.setDetailImagery(lastImageryPayload.detailCanvas,lastImageryPayload.detailBounds,lastImageryPayload.detailReady);
    }
  }

  function fallback(){
    if(renderer&&renderer.dispose)try{renderer.dispose();}catch(_){}
    usingCPU=true;gpu.hidden=true;cpu.hidden=false;
    renderer=render.canvasRenderer(core,cpu,texture);
    syncVisualState(true);
    setStatusText();
    var modeSel=$('renderMode');
    if(modeSel&&preferredMode==='cpu')modeSel.value='cpu';
  }

  function initRenderer(){
    if(!texture)return;
    if(renderer&&renderer.dispose)try{renderer.dispose();}catch(_){}
    if(preferredMode==='cpu'){
      fallback();
      return;
    }
    try{
      renderer=render.webglRenderer(core,gpu,texture);
      usingCPU=false;gpu.hidden=false;cpu.hidden=true;
      syncVisualState(true);
      setStatusText();
    }catch(err){
      fallback();
    }
  }

  function projectScaled(lat,lon,s){
    var p=core.project(lat,lon,v,s.w,s.h);
    if(opticalScale===1)return p;
    return {
      x:s.w/2+(p.x-s.w/2)*opticalScale,
      y:s.h/2+(p.y-s.h/2)*opticalScale,
      visible:p.visible
    };
  }

  function drawGraticule(s){
    if(!overlay||!overlay.stroke)return;
    overlay.save&&overlay.save();
    overlay.strokeStyle='rgba(155,205,222,0.12)';
    overlay.lineWidth=1;
    var step=v.zoom>=3?15:30;
    for(var lat=-60;lat<=60;lat+=step){
      overlay.beginPath();
      var started=false;
      for(var lon=-180;lon<=180;lon+=6){
        var p=projectScaled(lat,lon,s);
        if(p.visible){
          if(!started){overlay.moveTo(p.x,p.y);started=true;}
          else overlay.lineTo(p.x,p.y);
        }else started=false;
      }
      overlay.stroke();
    }
    for(var mlon=-180;mlon<180;mlon+=step){
      overlay.beginPath();
      var mStarted=false;
      for(var mlat=-84;mlat<=84;mlat+=6){
        var mp=projectScaled(mlat,mlon,s);
        if(mp.visible){
          if(!mStarted){overlay.moveTo(mp.x,mp.y);mStarted=true;}
          else overlay.lineTo(mp.x,mp.y);
        }else mStarted=false;
      }
      overlay.stroke();
    }
    overlay.restore&&overlay.restore();
  }

  function drawRegionBoundary(region,s){
    var centerP=projectScaled(region.lat,region.lon,s);
    if(!centerP.visible)return;
    var pts=[];
    var allVis=true;
    for(var i=0;i<region.footprintLatLon.length;i++){
      var fp=projectScaled(region.footprintLatLon[i].lat,region.footprintLatLon[i].lon,s);
      if(!fp.visible)allVis=false;
      pts.push(fp);
    }
    // Draw exact geographic survey polygon when large enough on screen.
    if(allVis&&pts.length===4){
      var diag=Math.hypot(pts[2].x-pts[0].x,pts[2].y-pts[0].y);
      if(diag>=4){
        overlay.beginPath();
        overlay.moveTo(pts[0].x,pts[0].y);
        for(var k=1;k<4;k++)overlay.lineTo(pts[k].x,pts[k].y);
        overlay.closePath&&overlay.closePath();
        overlay.fillStyle='rgba(255,210,127,0.22)';
        overlay.fill();
        overlay.lineWidth=2;
        overlay.strokeStyle='#ffd27f';
        overlay.stroke();
      }
    }
    // Unmistakable coverage locator bracket around the 1.2 x 1.0 km survey footprint.
    var box=Math.max(13,Math.min(34,11+v.zoom*3.2*opticalScale));
    var corner=Math.max(5,box*0.36);
    var bx=centerP.x,by=centerP.y;
    overlay.strokeStyle='#ffd27f';
    overlay.lineWidth=2;
    overlay.beginPath();
    // Top-left
    overlay.moveTo(bx-box,by-box+corner);overlay.lineTo(bx-box,by-box);overlay.lineTo(bx-box+corner,by-box);
    // Top-right
    overlay.moveTo(bx+box-corner,by-box);overlay.lineTo(bx+box,by-box);overlay.lineTo(bx+box,by-box+corner);
    // Bottom-right
    overlay.moveTo(bx+box,by+box-corner);overlay.lineTo(bx+box,by+box);overlay.lineTo(bx+box-corner,by+box);
    // Bottom-left
    overlay.moveTo(bx-box+corner,by+box);overlay.lineTo(bx-box,by+box);overlay.lineTo(bx-box,by+box-corner);
    overlay.stroke();
  }

  function markers(s){
    if(!overlay)return;
    overlay.setTransform(marker.width/s.w,0,0,marker.height/s.h,0,0);
    overlay.clearRect(0,0,s.w,s.h);
    if(geo)drawGraticule(s);

    function ring(p,color,label,sublabel){
      if(!p.visible||p.x<0||p.x>s.w||p.y<0||p.y>s.h)return;
      overlay.beginPath();overlay.arc(p.x,p.y,8,0,2*Math.PI);
      overlay.fillStyle='rgba(5,15,25,.8)';overlay.fill();overlay.lineWidth=2;overlay.strokeStyle=color;overlay.stroke();
      overlay.beginPath();overlay.arc(p.x,p.y,3,0,2*Math.PI);overlay.fillStyle=color;overlay.fill();
      if(label){
        overlay.font='600 12px system-ui, sans-serif';overlay.textBaseline='middle';
        var width=overlay.measureText(label).width;
        var x=p.x+16;if(x+width>s.w-8)x=p.x-16-width;
        overlay.lineWidth=4;overlay.strokeStyle='#081522';overlay.strokeText(label,x,p.y-(sublabel?6:1));overlay.fillStyle='#edfaff';overlay.fillText(label,x,p.y-(sublabel?6:1));
        if(sublabel){
          overlay.font='10.5px system-ui, sans-serif';
          var sw=overlay.measureText(sublabel).width;
          var sx=p.x+16;if(sx+sw>s.w-8)sx=p.x-16-sw;
          overlay.lineWidth=3;overlay.strokeStyle='#081522';overlay.strokeText(sublabel,sx,p.y+9);overlay.fillStyle='#ffd27f';overlay.fillText(sublabel,sx,p.y+9);
        }
      }
    }

    if(geo&&geo.REGIONS){
      for(var i=0;i<geo.REGIONS.length;i++){
        var reg=geo.REGIONS[i];
        drawRegionBoundary(reg,s);
        var rp=projectScaled(reg.lat,reg.lon,s);
        ring(rp,'#ffd27f',reg.shortName,v.zoom>=2.4?'20 m IGLD85 · 1.2×1.0 km':'Verified 20 m survey');
      }
    }else{
      var region=core.project(core.REGION.lat,core.REGION.lon,v,s.w,s.h);
      ring(region,'#ffd27f','Illinois Beach');
    }

    if(selected&&!selected.region)ring(projectScaled(selected.lat,selected.lon,s),'#81e8ff','');
    // Centre reticle, useful with keyboard and the Select centre button.
    overlay.strokeStyle='rgba(255,255,255,.45)';overlay.lineWidth=1;
    overlay.beginPath();overlay.moveTo(s.w/2-5,s.h/2);overlay.lineTo(s.w/2+5,s.h/2);
    overlay.moveTo(s.w/2,s.h/2-5);overlay.lineTo(s.w/2,s.h/2+5);overlay.stroke();
  }

  function coords(lat,lon){
    return Math.abs(lat).toFixed(2)+'° '+(lat>=0?'N':'S')+' · '+Math.abs(lon).toFixed(2)+'° '+(lon>=0?'E':'W');
  }

  function updateReadouts(){
    $('centerReadout').textContent='Centre: '+coords(v.lat,v.lon);
    $('zoomReadout').textContent=(v.zoom*opticalScale).toFixed(1)+'×';
    if(geo){
      var near=geo.nearestRegion(v.lat,v.lon);
      var lod=geo.lodInfoForZoom(v.zoom*opticalScale,near?near.distanceKm:Infinity);
      var lodEl=$('lodReadout');
      if(lodEl)lodEl.textContent=lod.label;
      var streamEl=$('streamReadout');
      if(streamEl&&streamer){
        var st=streamer.getStats();
        streamEl.textContent='Bands '+st.loadedChunks+'/'+st.totalChunks+' · '+Math.round(st.cachedBytes/1024)+' / '+Math.round(st.maxCacheBytes/1024)+' KiB';
      }
      var cursorEl=$('cursorReadout');
      if(cursorEl){
        var pt=hoverCoord||v;
        var utmText='';
        if(pt.lat>=-80&&pt.lat<=84){
          var u=geo.latLonToUTM(pt.lat,pt.lon);
          utmText=' · UTM '+u.zone+u.hemisphere+' E'+Math.round(u.easting)+' N'+Math.round(u.northing);
        }
        cursorEl.textContent=coords(pt.lat,pt.lon)+utmText;
      }
    }
  }

  function requestVisibleBands(){
    if(streamer){
      var s=size();
      streamer.requestVisible(v,s.w,s.h);
    }
    if(imageryStreamer&&visualOpts.layer!=='elevation'){
      imageryStreamer.updateView(v,{maxLod:usingCPU?1:2});
    }
  }

  function paint(now){
    frame=0;if(!renderer)return;
    if(imageryDirty)syncVisualState(false);
    if(activeTransition){
      var elapsed=(now-activeTransition.startMs)/Math.max(1,activeTransition.durationMs);
      var t=Math.max(0,Math.min(1,elapsed));
      if(geo){
        v=geo.interpolateGlobeView(activeTransition.fromView,activeTransition.toView,t);
        var e=geo.easeInOutCubic(t);
        opticalScale=activeTransition.fromScale+(activeTransition.toScale-activeTransition.fromScale)*e;
      }
      if(t>=1){
        var done=activeTransition.onComplete;
        activeTransition=null;
        if(done)done();
      }else{
        redraw();
      }
    }
    var s=fit();
    try{renderer.draw(v,opticalScale);}catch(err){
      if(!usingCPU){fallback();s=fit();renderer.draw(v,opticalScale);}else{showFailure(err);return;}
    }
    markers(s);
    updateReadouts();
    drawCount++;
    if(document.body)document.body.dataset.frames=String(drawCount);
  }

  function redraw(){if(!frame)frame=requestAnimationFrame(paint);}
  function cancelTransition(){
    if(activeTransition){
      activeTransition=null;
      opticalScale=1;
      var banner=$('handoffBanner');
      if(banner)banner.hidden=true;
    }
  }
  function change(next){
    cancelTransition();
    v=next;
    requestVisibleBands();
    redraw();
  }

  function selectPoint(lat,lon,regionFlag,regionObj){
    var reg=regionObj||(regionFlag&&geo?geo.getRegion('lake'):null);
    selected={lat:lat,lon:lon,region:Boolean(regionFlag||reg),regionId:reg?reg.id:null};
    var row=core.clamp(Math.round((lat-core.LAT0)/core.STEP),0,core.ROWS-1);
    var bandReady=!streamer||streamer.isRowLoaded(row);
    var sample=values&&bandReady?core.sample(values,lat,lon):null;
    $('selectionReadout').textContent=(selected.region?core.REGION.name+' · ':'')+coords(lat,lon);
    $('elevationReadout').textContent=sample?(sample.meters.toLocaleString()+' m (GEBCO MSL)'):'Streaming band…';
    if(selected.region){
      $('regionStatus').textContent='Local 20 m NOAA/USACE dataset available (EPSG:6345 UTM 16N · EPSG:5609 IGLD85). Globe sample uses its own coarser WGS84/MSL reference.';
    }else if(geo){
      var near=geo.nearestRegion(lat,lon);
      var distNote=near?(' Nearest registered survey: '+near.region.shortName+' ('+Math.round(near.distanceKm).toLocaleString()+' km away).'):'';
      $('regionStatus').textContent='No local simulation grid or high-resolution coverage here (0.5° GEBCO navigation only).'+distNote;
    }else{
      $('regionStatus').textContent='No local simulation grid selected here. Only Illinois Beach is currently available.';
    }
    var utmEl=$('utmReadout');
    if(utmEl&&geo){
      if(lat>=-80&&lat<=84){
        var u=geo.latLonToUTM(lat,lon,selected.region?16:undefined);
        utmEl.textContent=u.epsgHint+' · E '+Math.round(u.easting).toLocaleString()+' m, N '+Math.round(u.northing).toLocaleString()+' m';
      }else{
        utmEl.textContent='Outside UTM bounds (polar)';
      }
    }
    var covEl=$('coverageBadge');
    if(covEl){
      covEl.textContent=selected.region?'Verified 20 m coverage':'No local coverage';
      if(covEl.dataset)covEl.dataset.state=selected.region?'available':'none';
    }
    redraw();
  }

  function selectAt(x,y){
    if(!values)return;
    var s=size();
    if(geo&&geo.REGIONS){
      for(var i=0;i<geo.REGIONS.length;i++){
        var reg=geo.REGIONS[i];
        var rp=projectScaled(reg.lat,reg.lon,s);
        if(rp.visible&&Math.hypot(rp.x-x,rp.y-y)<24){
          selectPoint(reg.lat,reg.lon,true,reg);return;
        }
      }
    }else{
      var region=core.project(core.REGION.lat,core.REGION.lon,v,s.w,s.h);
      if(region.visible&&Math.hypot(region.x-x,region.y-y)<22){
        selectPoint(core.REGION.lat,core.REGION.lon,true);return;
      }
    }
    var p=core.pick(x,y,v,s.w,s.h);
    if(p){
      var hitReg=geo?geo.findRegionAt(p.lat,p.lon,0.02):null;
      selectPoint(p.lat,p.lon,Boolean(hitReg),hitReg);
    }
  }

  function startSurveyHandoff(regionId,dryRun){
    var reg=geo?geo.getRegion(regionId||'lake'):null;
    if(!reg)return null;
    var url=geo.buildSurveyHandoffUrl(reg,v,{entry:'orbit-flyin'});
    selectPoint(reg.lat,reg.lon,true,reg);
    var banner=$('handoffBanner');
    if(banner){
      banner.hidden=false;
      banner.textContent='Entering '+reg.shortName+' 3D survey · WGS84/GEBCO MSL → EPSG:6345 UTM 16N · EPSG:5609 IGLD85…';
    }
    function complete(){
      if(!dryRun&&window.location)window.location.href=url;
    }
    if(reducedMotion||dryRun){
      v=core.view(reg.lat,reg.lon,6);
      opticalScale=1;
      requestVisibleBands();
      redraw();
      complete();
      return url;
    }
    activeTransition={
      startMs:typeof performance!=='undefined'?performance.now():Date.now(),
      durationMs:950,
      fromView:{lat:v.lat,lon:v.lon,zoom:v.zoom},
      toView:core.view(reg.lat,reg.lon,6),
      fromScale:opticalScale,
      toScale:1.42,
      onComplete:complete
    };
    requestVisibleBands();
    redraw();
    return url;
  }

  function relative(e){var r=stage.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};}
  function onDown(e){
    if(!values||e.button>0)return;
    cancelTransition();
    var p=relative(e);if(!pointers.size){gestureMoved=false;downAt=p;}else gestureMoved=true;
    pointers.set(e.pointerId,p);
    if(stage.setPointerCapture)stage.setPointerCapture(e.pointerId);
  }
  function onMove(e){
    var p=relative(e),s=size();
    if(!pointers.has(e.pointerId)){
      if(values&&geo){
        var hp=core.pick(p.x,p.y,v,s.w,s.h);
        if(hp){hoverCoord=hp;updateReadouts();}
      }
      return;
    }
    var old=pointers.get(e.pointerId),previous=Array.from(pointers.values());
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
  var enterBtn=$('enterSurvey3D');
  if(enterBtn){
    enterBtn.addEventListener('click',function(){if(values)startSurveyHandoff('lake',false);});
  }
  var modeSel=$('renderMode');
  var layerSel=$('globeLayer'),lightSel=$('globeLighting'),cloudsBtn=$('globeClouds');
  if(layerSel){
    layerSel.addEventListener('change',function(){
      visualOpts.layer=layerSel.value;
      syncVisualState();
      if(imageryStreamer&&visualOpts.layer!=='elevation')imageryStreamer.updateView(v,{maxLod:usingCPU?1:2});
      redraw();
    });
  }
  if(lightSel){
    lightSel.addEventListener('change',function(){
      visualOpts.lighting=lightSel.value;
      syncVisualState();
      redraw();
    });
  }
  if(cloudsBtn){
    cloudsBtn.addEventListener('click',function(){
      visualOpts.clouds=!visualOpts.clouds;
      cloudsBtn.setAttribute('aria-pressed',String(visualOpts.clouds));
      syncVisualState();
      redraw();
    });
  }
  window.addEventListener('pagehide',function(){
    if(imageryStreamer)imageryStreamer.dispose();
    if(renderer&&renderer.dispose)try{renderer.dispose();}catch(_){}
  });

  if(modeSel){
    modeSel.value=preferredMode;
    modeSel.addEventListener('change',function(){
      preferredMode=modeSel.value==='cpu'?'cpu':'auto';
      if(texture){initRenderer();redraw();}
    });
  }

  window.addEventListener('resize',function(){requestVisibleBands();redraw();});
  if(window.ResizeObserver)new ResizeObserver(function(){requestVisibleBands();redraw();}).observe(stage);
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

  function finishReturnArrival(){
    if(!handoffParams.isReturn||!geo)return;
    var reg=geo.getRegion(handoffParams.region||'lake')||geo.REGIONS[0];
    selectPoint(reg.lat,reg.lon,true,reg);
    if(!reducedMotion){
      activeTransition={
        startMs:typeof performance!=='undefined'?performance.now():Date.now(),
        durationMs:750,
        fromView:core.view(reg.lat,reg.lon,Math.min(6,Math.max(4.5,v.zoom))),
        toView:core.view(reg.lat,reg.lon,3.5),
        fromScale:1.18,
        toScale:1.0,
        onComplete:function(){opticalScale=1;redraw();}
      };
    }else{
      v=core.view(reg.lat,reg.lon,3.5);
      opticalScale=1;
    }
    redraw();
  }

  function exposeApi(){
    if(!geo)return;
    window.__HIVETERRA_GLOBE__={
      getState:function(){
        var s=size();
        return {
          backend:usingCPU?'canvas2d':'webgl',
          rendererName:renderer?renderer.name:null,
          capabilities:capabilities,
          view:{lat:v.lat,lon:v.lon,zoom:v.zoom,opticalScale:opticalScale},
          viewport:{width:Math.round(s.w),height:Math.round(s.h)},
          selected:selected,
          roundTripFrom:roundTripFrom,
          streaming:streamer?streamer.getStats():null,
          imagery:imageryStreamer?imageryStreamer.getStats():null,
          layer:visualOpts.layer,
          lighting:visualOpts.lighting,
          clouds:visualOpts.clouds,
          visibleChunks:manifest?geo.visibleChunkIndices(manifest,v,s.w,s.h):[],
          regions:geo.REGIONS.map(function(r){return {id:r.id,name:r.name,lat:r.lat,lon:r.lon,horizontalCRS:r.horizontalCRS,verticalDatum:r.verticalDatum};}),
          frames:drawCount
        };
      },
      setView:function(lat,lon,zoomVal){
        change(core.view(lat,lon,zoomVal));
      },
      selectRegion:function(id){
        var reg=geo.getRegion(id||'lake');
        if(!reg)return;
        change(core.view(reg.lat,reg.lon,3.5));
        selectPoint(reg.lat,reg.lon,true,reg);
      },
      selectLatLon:function(lat,lon){
        var hitReg=geo.findRegionAt(lat,lon,0.02);
        selectPoint(lat,lon,Boolean(hitReg),hitReg);
      },
      setRenderMode:function(mode){
        preferredMode=mode==='cpu'?'cpu':'auto';
        if(modeSel)modeSel.value=preferredMode;
        if(texture){initRenderer();redraw();}
      },
      startHandoff:function(regionId,dryRun){
        return startSurveyHandoff(regionId||'lake',Boolean(dryRun));
      }
    };
  }

  function load(){
    if(loading)return;loading=true;
    $('retryGlobe').hidden=true;$('globeLoading').hidden=false;
    $('globeLoading').textContent='Loading GEBCO manifest & visible elevation bands…';
    $('rendererStatus').textContent='Loading local data…';
    fetchOK('data/globe/manifest.json').then(function(r){return r.json();}).then(function(m){
      core.validateManifest(m);
      manifest=m;
      if($('globalProvenance')){
        $('globalProvenance').textContent=m.citation+' (DOI '+m.doi+'). 259,200 point samples; ice-surface edition, not a global water-flow model.';
      }
      if(geo){
        // Progressive visible-LOD chunk streaming (bounded concurrency & cache).
        streamer=geo.createChunkStreamer(m,{
          maxConcurrent:2,
          maxCacheBytes:518400,
          fetchChunk:function(meta){
            return fetchOK('data/globe/'+meta.file).then(function(r){return r.arrayBuffer();});
          },
          verifyHash:verifySHA,
          onBandLoaded:function(){
            values=streamer.values;
            texture=geo.buildProgressiveTexture(core,values,streamer.isRowLoaded);
            if(!renderer){
              initRenderer();
              $('globeLoading').hidden=true;
              loading=false;
              finishReturnArrival();
            }else if(renderer.updateTexture){
              renderer.updateTexture(texture);
            }
            if(selected&&values){
              var row=core.clamp(Math.round((selected.lat-core.LAT0)/core.STEP),0,core.ROWS-1);
              if(streamer.isRowLoaded(row)){
                var sample=core.sample(values,selected.lat,selected.lon);
                $('elevationReadout').textContent=sample.meters.toLocaleString()+' m (GEBCO MSL)';
              }
            }
            redraw();
          },
          onError:function(err){
            loading=false;showFailure(err);
          }
        });
        values=streamer.values;
        exposeApi();
        requestVisibleBands();
        return;
      }
      // Legacy fallback path when globe-geo.js is not loaded (e.g. legacy VM sandbox tests).
      return Promise.all(m.chunks.map(function(c){
        return fetchOK('data/globe/'+c.file).then(function(r){return r.arrayBuffer();}).then(function(b){
          if(b.byteLength!==c.bytes)throw Error('Truncated globe chunk.');
          return verifySHA(b,c.sha256).then(function(){return b;});
        });
      })).then(function(buffers){
        values=core.decode(m,buffers);texture=core.texture(values);
        initRenderer();
        $('globeLoading').hidden=true;loading=false;redraw();
      });
    }).catch(function(err){loading=false;showFailure(err);});
  }
  function loadImagery(){
    if(!imagery)return;
    fetchOK('data/earth-imagery/manifest.json').then(function(r){return r.json();}).then(function(m){
      imagery.validateManifest(m);
      var compact=(window.innerWidth&&window.innerWidth<=840)||preferredMode==='cpu';
      imageryStreamer=imagery.createImageryStreamer(m,{
        baseUrl:'data/earth-imagery/',
        maxConcurrent:4,
        maxCachedTiles:compact?16:24,
        maxCacheBytes:compact?2*1024*1024:4*1024*1024,
        atlasWidth:compact?1024:2048,
        atlasHeight:compact?512:1024,
        onUpdate:function(payload){
          lastImageryPayload=payload;
          imageryDirty=true;
          redraw();
        }
      });
      imageryStreamer.loadBase().then(function(){
        if(imageryStreamer&&visualOpts.layer!=='elevation')imageryStreamer.updateView(v,{maxLod:usingCPU?1:2});
      });
    }).catch(function(){
      visualOpts.layer='elevation';
      syncVisualState();
      redraw();
    });
  }

  $('retryGlobe').addEventListener('click',load);
  load();
  loadImagery();
}());
