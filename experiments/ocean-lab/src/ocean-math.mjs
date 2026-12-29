export const PRESETS = Object.freeze({
  pocket: Object.freeze({resolution:64, grid:48, dpr:0.8, pixels:600000}),
  balanced: Object.freeze({resolution:128, grid:80, dpr:1.25, pixels:1200000}),
  ultra: Object.freeze({resolution:256, grid:120, dpr:1.5, pixels:2600000}),
  cinematic: Object.freeze({resolution:256, grid:160, dpr:2, pixels:4500000})
});
export const PATCH=320, SEED=5742;
export function renderSize(w,h,dpr,p) {
  w=Math.max(1,w); h=Math.max(1,h);
  const scale=Math.min(dpr,p.dpr,Math.sqrt(p.pixels/(w*h)));
  return [Math.max(1,Math.floor(w*scale)),Math.max(1,Math.floor(h*scale))];
}
export function makeGrid(n) {
  if(!Number.isInteger(n)||n<2||n>200)throw Error('Invalid mesh size');
  const a=new Uint32Array(n*n*6);
  let k=0;
  for(let z=0;z<n;z++)for(let x=0;x<n;x++){
    const i=z*(n+1)+x; a[k++]=i;a[k++]=i+n+1;a[k++]=i+1;
    a[k++]=i+1;a[k++]=i+n+1;a[k++]=i+n+2;
  }
  return a;
}
export function advance(time,delta,speed,paused){
  return time+(paused?0:Math.max(0,Math.min(delta,0.05))*Math.max(0,Math.min(speed,2)));
}
export function camera(yaw,pitch,height) {
  const c=Math.cos(pitch),s=Math.sin(pitch),a=Math.sin(yaw),b=Math.cos(yaw);
  return {position:[0,height,0],forward:[a*c,-s,-b*c],right:[b,0,a],up:[a*s,c,-b*s]};
}
