/* Actual spherical ray projection; WebGL fast path, progressive texture upload
 * and capped Canvas2D low-power fallback. */
(function(root,factory){
  var api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.HiveTerraGlobeRender=api;
}(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  function cpuPixels(core,texture,v,w,h,pixels,opticalScale){
    var scale=Number.isFinite(opticalScale)&&opticalScale>0?opticalScale:1;
    var r=core.radius(w,h,v)*scale,b=core.basis(v),cx=w/2,cy=h/2;
    for(var y=0;y<h;y++)for(var x=0;x<w;x++){
      var k=(y*w+x)*4,nx=(x+0.5-cx)/r,ny=(cy-y-0.5)/r,q=nx*nx+ny*ny;
      if(q>1){
        var halo=Math.max(0,1-(q-1)/0.045)*0.35;
        pixels[k]=Math.round(7+32*halo);pixels[k+1]=Math.round(15+105*halo);pixels[k+2]=Math.round(27+145*halo);
      }else{
        var p=core.fromDisk(nx,ny,b),i=4*core.sampleIndex(p.lat,p.lon);
        var light=Math.max(0,(-0.47*nx+0.32*ny+0.82*p.z));
        var s=0.58+0.42*light+0.10*Math.pow(1-p.z,2);
        for(var c=0;c<3;c++)pixels[k+c]=Math.min(255,Math.round(texture[i+c]*s));
      }
      pixels[k+3]=255;
    }
    return pixels;
  }
  function canvasRenderer(core,canvas,texture){
    var ctx=canvas.getContext('2d',{alpha:false}),image=null,currentTexture=texture;
    if(!ctx)throw Error('Canvas rendering unavailable.');
    return {
      name:'Canvas2D fallback',
      updateTexture:function(nextTexture){currentTexture=nextTexture;},
      dispose:function(){image=null;},
      draw:function(v,opticalScale){
        var w=canvas.width,h=canvas.height;
        if(!image||image.width!==w||image.height!==h)image=ctx.createImageData(w,h);
        cpuPixels(core,currentTexture,v,w,h,image.data,opticalScale);ctx.putImageData(image,0,0);
      }
    };
  }
  function webglRenderer(core,canvas,texture){
    var gl=canvas.getContext('webgl',{alpha:false,antialias:false,depth:false,stencil:false,powerPreference:'low-power'});
    if(!gl)throw Error('WebGL unavailable.');
    var high=gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER,gl.HIGH_FLOAT);
    var vertex='attribute vec2 a; void main(){gl_Position=vec4(a,0.0,1.0);}';
    var fragment=[
      'precision '+(high&&high.precision>0?'highp':'mediump')+' float;',
      'uniform vec2 size; uniform float radius; uniform vec3 front; uniform vec3 right; uniform vec3 up; uniform sampler2D surface;',
      'const float PI=3.141592653589793;',
      'void main(){',
      'vec2 p=(gl_FragCoord.xy-size*0.5)/radius; float q=dot(p,p);',
      'if(q>1.0){float halo=max(0.0,1.0-(q-1.0)/0.045)*0.35; gl_FragColor=vec4((vec3(7.0,15.0,27.0)+vec3(32.0,105.0,145.0)*halo)/255.0,1.0);return;}',
      'float z=sqrt(max(0.0,1.0-q));vec3 world=right*p.x+up*p.y+front*z;',
      'float lon=atan(world.z,world.x);float lat=asin(clamp(world.y,-1.0,1.0));',
      'vec2 uv=vec2(fract((lon+PI)/(2.0*PI)),clamp((lat+PI*0.5)/PI,0.0,1.0));',
      'vec3 color=texture2D(surface,uv).rgb;',
      'float light=max(0.0,-0.47*p.x+0.32*p.y+0.82*z);',
      'float shade=0.58+0.42*light+0.10*pow(1.0-z,2.0);',
      'gl_FragColor=vec4(min(vec3(1.0),color*shade),1.0);}'
    ].join('\n');
    function shader(type,source){
      var s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);
      if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(s)||'Shader compile failed.');
      return s;
    }
    var vs=shader(gl.VERTEX_SHADER,vertex),fs=shader(gl.FRAGMENT_SHADER,fragment);
    var prog=gl.createProgram();gl.attachShader(prog,vs);gl.attachShader(prog,fs);gl.linkProgram(prog);
    if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(prog)||'Shader link failed.');
    gl.useProgram(prog);
    var buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    var pos=gl.getAttribLocation(prog,'a');gl.enableVertexAttribArray(pos);gl.vertexAttribPointer(pos,2,gl.FLOAT,false,0,0);
    var tex=gl.createTexture();gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tex);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,core.COLS,core.ROWS,0,gl.RGBA,gl.UNSIGNED_BYTE,texture);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    var u={};['size','radius','front','right','up','surface'].forEach(function(n){u[n]=gl.getUniformLocation(prog,n);});
    gl.uniform1i(u.surface,0);
    return {
      name:'WebGL',
      updateTexture:function(nextTexture){
        if(gl.isContextLost())return;
        gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,tex);
        gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,core.COLS,core.ROWS,gl.RGBA,gl.UNSIGNED_BYTE,nextTexture);
      },
      dispose:function(){
        if(gl.isContextLost())return;
        gl.deleteTexture(tex);gl.deleteBuffer(buffer);gl.deleteProgram(prog);gl.deleteShader(vs);gl.deleteShader(fs);
      },
      draw:function(v,opticalScale){
        if(gl.isContextLost())throw Error('WebGL context lost.');
        var scale=Number.isFinite(opticalScale)&&opticalScale>0?opticalScale:1;
        var w=canvas.width,h=canvas.height,b=core.basis(v);
        gl.viewport(0,0,w,h);gl.uniform2f(u.size,w,h);gl.uniform1f(u.radius,core.radius(w,h,v)*scale);
        gl.uniform3fv(u.front,b.front);gl.uniform3fv(u.right,b.right);gl.uniform3fv(u.up,b.up);
        gl.drawArrays(gl.TRIANGLES,0,3);
      }
    };
  }
  return {cpuPixels:cpuPixels,canvasRenderer:canvasRenderer,webglRenderer:webglRenderer};
}));
