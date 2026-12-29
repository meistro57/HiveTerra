uniform float time;
uniform float sunAngle;
uniform float sunAzimuth;
uniform float clarity;
varying vec3 worldPos;
varying float depthM;
varying vec2 uvCell;
varying vec4 edges;
float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.0-2.0*f);return mix(mix(hash(i),hash(i+vec2(1,0)),u.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),u.x),u.y);}
void main(){
  vec2 p=worldPos.xz;
  float k=time;
  vec3 toEye=normalize(cameraPosition-worldPos);
  float dist=length(cameraPosition-worldPos);
  float nearFactor=exp(-dist*.00075);
  float warp=noise(p*.015)*6.0+noise(p*.044)*2.5;
  float wave=sin(dot(p,vec2(.091,.027))+k*.93+warp);
  float fine=sin(dot(p,vec2(.172,.064))-k*.74+warp*1.8);
  float crossWave=sin(dot(p,vec2(-.037,.143))+k*.45+noise(p*.024)*8.0);
  vec2 slope=vec2(.044,.023)*wave+vec2(.019,.008)*fine+vec2(-.006,.021)*crossWave;
  slope+=nearFactor*.014*vec2(sin(p.x*.65+p.y*.23+k*1.5+warp),cos(p.x*.23-p.y*.54-k*1.1+warp));
  vec3 n=normalize(vec3(slope.x,1.,slope.y));
  vec3 sun=normalize(vec3(cos(sunAzimuth)*cos(sunAngle),sin(sunAngle),sin(sunAzimuth)*cos(sunAngle)));
  vec3 r=reflect(-toEye,n);
  float skyMix=pow(max(r.y,0.0),.6);
  vec3 sky=mix(vec3(.13,.29,.35),vec3(.025,.095,.18),skyMix);
  float h=pow(max(dot(r,sun),0.),145.);
  sky+=vec3(1.0,.63,.29)*h*.22;
  float attenuation=1.-exp(-depthM*clarity*.32);
  vec3 body=mix(vec3(.035,.18,.145),vec3(.003,.029,.055),attenuation);
  body+=vec3(.003,.012,.01)*noise(p*.037);
  float fr=.035+.965*pow(1.-clamp(dot(toEye,n),0.,1.),5.);
  vec3 col=mix(body,sky,fr);
  float shine=pow(max(dot(n,normalize(sun+toEye)),0.0),240.0);
  col+=vec3(1.0,.76,.39)*shine*.24;
  float border=max(max(edges.x*(1.-smoothstep(0.,.22,uvCell.x)),edges.y*smoothstep(.78,1.,uvCell.x)),max(edges.z*(1.-smoothstep(0.,.22,uvCell.y)),edges.w*smoothstep(.78,1.,uvCell.y)));
  float flecks=smoothstep(.48,.83,noise(p*.53+vec2(k*.16,-k*.1)));
  col=mix(col,vec3(.69,.85,.77),border*flecks*.44);
  gl_FragColor=vec4(col,1.);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
