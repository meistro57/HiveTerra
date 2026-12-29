struct Scene {
  eye: vec4f,
  front: vec4f,
  right: vec4f,
  up: vec4f,
  screen: vec4f, // width, height, tan(hfov/2) vertical, simulation size
  surface: vec4f, // patch size, mesh cells, absolute time, sun angle
  appearance: vec4f // exposure, foam, cloud amount, spare
}
@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<storage,read> displacement: array<vec4f>;
@group(0) @binding(2) var<storage,read> normalFoam: array<vec4f>;
const PI=3.141592654;
fn sunDirection()->vec3f { return normalize(vec3f(-0.48,sin(scene.surface.w),-0.8)); }
fn hash(p:vec2f)->f32 {
  return fract(sin(dot(p,vec2f(127.1,311.7)))*43758.5453);
}
fn noise(p:vec2f)->f32 {
  let i=floor(p);let f=fract(p);let u=f*f*(3.0-2.0*f);
  return mix(mix(hash(i),hash(i+vec2f(1,0)),u.x),mix(hash(i+vec2f(0,1)),hash(i+vec2f(1,1)),u.x),u.y);
}
fn clouds(p:vec2f)->f32 {
  var a=0.5;var v=0.0;var q=p;
  for(var i=0;i<4;i++){v+=a*noise(q);q=mat2x2f(1.65,1.1,-1.1,1.65)*q+vec2f(2.3,8.1);a*=0.5;}
  return v;
}
fn sky(d:vec3f)->vec3f {
  let sun=sunDirection();
  let y=max(d.y,0.0);
  let h=pow(1.0-y,5.0);
  let warm=vec3f(1.2,0.66,0.33);
  let zen=vec3f(0.055,0.19,0.34);
  let sm=max(dot(d,sun),0.0);
  var color=mix(zen,vec3f(0.59,0.69,0.74),h)+warm*pow(sm,14.0)*0.35;
  let p=d.xz/(max(d.y,0.04)+0.22)*2.4+vec2f(scene.surface.z*0.009,0.3);
  let density=smoothstep(0.37,0.72,clouds(p))*scene.appearance.z*smoothstep(0.0,0.12,y);
  let cloud=mix(vec3f(0.13,0.18,0.25),vec3f(0.55,0.51,0.45),pow(sm,3.0));
  color=mix(color,cloud,density*0.84);
  color+=warm*pow(sm,450.0)*12.0*(1.0-density);
  return color;
}
fn grade(color:vec3f)->vec3f {
  let c=max(color*scene.appearance.x,vec3f(0.0));
  return pow(clamp((c*(2.51*c+0.03))/(c*(2.43*c+0.59)+0.14),vec3f(0.0),vec3f(1.0)),vec3f(1.0/2.2));
}
@vertex fn skyVertex(@builtin(vertex_index) i:u32)->@builtin(position) vec4f {
  let x=f32((i<<1u)&2u)*2.0-1.0;let y=f32(i&2u)*2.0-1.0;
  return vec4f(x,y,0.9999,1.0);
}
@fragment fn skyFragment(@builtin(position) frag:vec4f)->@location(0) vec4f {
  let uv=vec2f(2.0*frag.x/scene.screen.x-1.0,1.0-2.0*frag.y/scene.screen.y);
  let d=normalize(scene.front.xyz+uv.x*scene.right.xyz*scene.screen.z*scene.screen.x/scene.screen.y+uv.y*scene.up.xyz*scene.screen.z);
  return vec4f(grade(sky(d)),1.0);
}
fn getFields(uv:vec2f, which:u32)->vec4f {
  let n=u32(scene.screen.w);
  let p=fract(uv)*f32(n);let a=vec2u(floor(p));let f=fract(p);
  let b=(a+vec2u(1,0))%vec2u(n);let c=(a+vec2u(0,1))%vec2u(n);let d=(a+vec2u(1,1))%vec2u(n);
  let ia=a.y*n+a.x;let ib=b.y*n+b.x;let ic=c.y*n+c.x;let id=d.y*n+d.x;
  if(which==0u){return mix(mix(displacement[ia],displacement[ib],f.x),mix(displacement[ic],displacement[id],f.x),f.y);}
  return mix(mix(normalFoam[ia],normalFoam[ib],f.x),mix(normalFoam[ic],normalFoam[id],f.x),f.y);
}
struct WaterVertex {
  @builtin(position) position:vec4f,
  @location(0) world:vec3f,
  @location(1) normal:vec3f,
  @location(2) foam:f32
}
@vertex fn waterVertex(@builtin(vertex_index) i:u32,@builtin(instance_index) tile:u32)->WaterVertex {
  let cells=u32(scene.surface.y);let stride=cells+1u;
  let uv=vec2f(f32(i%stride),f32(i/stride))/f32(cells);
  let shift=vec2f(f32(tile%3u)-1.0,f32(tile/3u)-1.0);
  let d=getFields(uv,0u);let nf=getFields(uv,1u);
  let p=(uv+shift-vec2f(0.5))*scene.surface.x;
  let world=vec3f(p.x+d.x,d.y,p.y+d.z);
  let q=world-scene.eye.xyz;
  let z=dot(q,scene.front.xyz); let x=dot(q,scene.right.xyz);let y=dot(q,scene.up.xyz);
  let zh=1400.0/1399.8*z-0.2*1400.0/1399.8;
  var o:WaterVertex;
  o.position=vec4f(x/(scene.screen.z*scene.screen.x/scene.screen.y),y/scene.screen.z,zh,z);
  o.world=world;o.normal=nf.xyz;o.foam=nf.w;return o;
}
@fragment fn waterFragment(v:WaterVertex)->@location(0) vec4f {
  let view=normalize(scene.eye.xyz-v.world);
  let distance=length(scene.eye.xyz-v.world);
  let detail=vec2f(sin(v.world.x*1.9+v.world.z*1.2+scene.surface.z*1.2),cos(v.world.x*1.1-v.world.z*1.7-scene.surface.z*1.3))*0.045*exp(-distance*0.006);
  let n=normalize(v.normal+vec3f(detail.x,0.0,detail.y));
  let reflected=reflect(-view,n);
  let fresnel=0.025+0.975*pow(1.0-clamp(dot(view,n),0.0,1.0),5.0);
  let body=vec3f(0.008,0.09,0.115)+0.024*max(n.y,0.0);
  var col=mix(body,sky(normalize(vec3f(reflected.x,max(reflected.y,0.0),reflected.z))),fresnel);
  let sun=sunDirection();let halfv=normalize(sun+view);
  let sparkle=pow(max(dot(n,halfv),0.0),180.0)*3.5+pow(max(dot(n,halfv),0.0),35.0)*0.26;
  col+=vec3f(1.0,0.72,0.42)*sparkle;
  let foam=clamp(v.foam*scene.appearance.y,0.0,1.0);
  let flecks=smoothstep(0.15,0.9,noise(v.world.xz*2.3+v.world.y*0.3));
  col=mix(col,vec3f(0.7,0.82,0.79),foam*(0.65+0.35*flecks));
  let haze=smoothstep(170.0,470.0,distance);
  col=mix(col,sky(normalize(vec3f(-view.x,0.015,-view.z))),haze);
  return vec4f(grade(col),1.0);
}
