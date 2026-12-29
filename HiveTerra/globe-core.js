/* Pure geometry and data rules for the GEBCO navigation globe. */
(function(root,factory){
  var api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.HiveTerraGlobe=api;
}(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  var DEG=Math.PI/180, COLS=720, ROWS=360, STEP=0.5;
  var LAT0=-90+60.5/240,LON0=-180+60.5/240;
  var DOI='10.5285/37c52e96-24ea-67ce-e063-7086abc05f29';
  var REGION={id:'lake',name:'Illinois Beach — Lake Michigan',lat:42.4306103,lon:-87.8023617,href:'index.html?terrain=lake'};
  function clamp(x,min,max){return Math.max(min,Math.min(max,x));}
  function wrap(lon){return ((lon+180)%360+360)%360-180;}
  function view(lat,lon,zoom){
    return {lat:clamp(Number.isFinite(lat)?lat:0,-89.9,89.9),lon:wrap(Number.isFinite(lon)?lon:0),zoom:clamp(Number.isFinite(zoom)?zoom:1,1,6)};
  }
  function dot(a,b){return a[0]*b[0]+a[1]*b[1]+a[2]*b[2];}
  function vector(lat,lon){
    var p=lat*DEG,l=lon*DEG,c=Math.cos(p);
    return [c*Math.cos(l),Math.sin(p),c*Math.sin(l)];
  }
  function basis(v){
    var p=v.lat*DEG,l=v.lon*DEG;
    return {front:vector(v.lat,v.lon),right:[-Math.sin(l),0,Math.cos(l)],up:[-Math.sin(p)*Math.cos(l),Math.cos(p),-Math.sin(p)*Math.sin(l)]};
  }
  function radius(w,h,v){return Math.min(w,h)*0.46*v.zoom;}
  function project(lat,lon,v,w,h){
    var b=basis(v),p=vector(lat,lon),r=radius(w,h,v);
    return {x:w/2+r*dot(p,b.right),y:h/2-r*dot(p,b.up),visible:dot(p,b.front)>=0};
  }
  function fromDisk(x,y,b){
    var sq=x*x+y*y;
    if(sq>1)return null;
    var z=Math.sqrt(Math.max(0,1-sq));
    var wx=b.right[0]*x+b.up[0]*y+b.front[0]*z;
    var wy=b.right[1]*x+b.up[1]*y+b.front[1]*z;
    var wz=b.right[2]*x+b.up[2]*y+b.front[2]*z;
    return {lat:Math.asin(clamp(wy,-1,1))/DEG,lon:wrap(Math.atan2(wz,wx)/DEG),z:z};
  }
  function pick(x,y,v,w,h){
    var r=radius(w,h,v);
    if(!(r>0))return null;
    return fromDisk((x-w/2)/r,(h/2-y)/r,basis(v));
  }
  function sampleIndex(lat,lon){
    var row=clamp(Math.round((lat-LAT0)/STEP),0,ROWS-1);
    var col=((Math.round((wrap(lon)-LON0)/STEP)%COLS)+COLS)%COLS;
    return row*COLS+col;
  }
  function sample(values,lat,lon){
    var i=sampleIndex(lat,lon),row=Math.floor(i/COLS),col=i%COLS;
    return {meters:values[i],lat:LAT0+row*STEP,lon:LON0+col*STEP};
  }
  function validateManifest(m){
    if(!m||m.format!=='hiveterra-globe-v1'||m.doi!==DOI||m.cols!==COLS||m.rows!==ROWS||
       m.units!=='m'||m.horizontalCRS!=='WGS84'||m.byteOrder!=='little-endian signed int16'||
       m.stepDegrees!==STEP||Math.abs(m.lat0-LAT0)>1e-8||Math.abs(m.lon0-LON0)>1e-8||
       !Number.isFinite(m.lat0)||!Number.isFinite(m.lon0)||!Array.isArray(m.chunks)||m.chunks.length!==4||
       !/^[a-f0-9]{64}$/.test(m.sha256||'')||!Number.isInteger(m.min)||!Number.isInteger(m.max)||
       m.min < -12000||m.max>10000||m.min>m.max) throw Error('Invalid GEBCO globe manifest.');
    m.chunks.forEach(function(c,i){
      if(!c||c.file!=='gebco-2025-halfdegree-'+i+'.i16'||c.rows!==90||c.startRow!==i*90||
         c.bytes!==90*COLS*2||!/^[a-f0-9]{64}$/.test(c.sha256||''))throw Error('Invalid globe chunk metadata.');
    });
    return m;
  }
  function decode(m,buffers){
    validateManifest(m);
    if(!Array.isArray(buffers)||buffers.length!==4)throw Error('Missing globe data chunks.');
    var e=new Int16Array(ROWS*COLS),lo=Infinity,hi=-Infinity,cursor=0;
    buffers.forEach(function(buffer,i){
      if(buffer.byteLength!==m.chunks[i].bytes)throw Error('Truncated globe chunk.');
      var b=ArrayBuffer.isView(buffer)?new DataView(buffer.buffer,buffer.byteOffset,buffer.byteLength):new DataView(buffer);
      for(var j=0;j<b.byteLength;j+=2){
        var z=b.getInt16(j,true);
        if(z< -12000||z>10000)throw Error('Invalid globe elevation.');
        e[cursor++]=z;lo=Math.min(lo,z);hi=Math.max(hi,z);
      }
    });
    if(lo!==m.min||hi!==m.max)throw Error('Globe range mismatch.');
    return e;
  }
  var stops=[
    [-11000,7,22,54],[-6500,12,40,83],[-3500,17,67,114],[-1000,29,111,152],
    [-120,53,162,178],[-1,95,193,187],[0,76,139,89],[400,108,151,91],
    [1200,164,157,104],[2400,164,128,99],[4200,207,196,177],[6500,244,243,231],[10000,255,255,255]
  ];
  function color(z){
    for(var k=1;k<stops.length;k++){
      if(z<=stops[k][0]){
        var a=stops[k-1],b=stops[k],t=clamp((z-a[0])/(b[0]-a[0]),0,1);
        return [a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t,a[3]+(b[3]-a[3])*t];
      }
    }
    return stops[stops.length-1].slice(1);
  }
  function texture(values){
    if(values.length!==ROWS*COLS)throw Error('Unexpected elevation count.');
    var pixels=new Uint8Array(ROWS*COLS*4);
    for(var y=0;y<ROWS;y++)for(var x=0;x<COLS;x++){
      var i=y*COLS+x,z=values[i],rgb=color(z);
      var east=values[y*COLS+(x+1)%COLS],west=values[y*COLS+(x+COLS-1)%COLS];
      var north=values[Math.min(ROWS-1,y+1)*COLS+x],south=values[Math.max(0,y-1)*COLS+x];
      // Stylized directional relief contrast, not calculated slopes.
      var shade=clamp(1+(west-east+north-south)/13000,0.75,1.25);
      for(var c=0;c<3;c++)pixels[4*i+c]=Math.round(clamp(rgb[c]*shade,0,255));
      pixels[4*i+3]=255;
    }
    return pixels;
  }
  function orbit(v,dx,dy,w,h){
    var degrees=180/Math.max(1,radius(w,h,v)*Math.PI);
    return view(v.lat+dy*degrees,v.lon-dx*degrees,v.zoom);
  }
  return {COLS:COLS,ROWS:ROWS,LAT0:LAT0,LON0:LON0,STEP:STEP,REGION:REGION,
    clamp:clamp,wrap:wrap,view:view,basis:basis,radius:radius,project:project,pick:pick,fromDisk:fromDisk,
    sampleIndex:sampleIndex,sample:sample,validateManifest:validateManifest,decode:decode,texture:texture,orbit:orbit};
}));
