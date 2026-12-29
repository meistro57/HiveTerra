// Geometry adapters do not mutate the measured raster or the solver.
export const DATUM=176;
export const WET_EPS=1e-4;
export function center(grid,i){
  return [((i%grid.cols)+.5-grid.cols/2)*grid.cellSize,
    (Math.floor(i/grid.cols)+.5-grid.rows/2)*grid.cellSize];
}
export function relief(grid){
  const n=grid.cols*grid.rows,p=new Float32Array(n*3),uv=new Float32Array(n*2),ix=[];
  for(let i=0;i<n;i++){
    const [x,z]=center(grid,i);
    p.set([x,grid.cells[i]?grid.elevation[i]-DATUM:0,z],i*3);
    uv.set([i%grid.cols/(grid.cols-1),Math.floor(i/grid.cols)/(grid.rows-1)],i*2);
  }
  for(let r=0;r<grid.rows-1;r++)for(let c=0;c<grid.cols-1;c++){
    const i=r*grid.cols+c,a=i,b=i+1,d=i+grid.cols,e=d+1;
    if(grid.cells[a]&&grid.cells[d]&&grid.cells[b])ix.push(a,d,b);
    if(grid.cells[b]&&grid.cells[d]&&grid.cells[e])ix.push(b,d,e);
  }
  return {positions:p,uv,indices:new Uint32Array(ix)};
}
export function depthAt(grid,sim,i){
  if(grid.cells[i]===0)return 0;
  if(grid.cells[i]===2)return Math.max(0,sim.sea.level-grid.elevation[i]);
  return Math.max(0,sim.water[i]);
}
export function makeWaterArrays(n){
  return {position:new Float32Array(n*18),depth:new Float32Array(n*6),local:new Float32Array(n*12),edges:new Float32Array(n*24),cells:new Uint32Array(n),count:0};
}
export function updateWater(grid,sim,out){
  const s=grid.cellSize/2, n=grid.rows*grid.cols;
  let cell=0;
  const corners=[[-1,-1],[-1,1],[1,-1],[1,-1],[-1,1],[1,1]];
  for(let i=0;i<n;i++){
    const depth=depthAt(grid,sim,i);
    if(!(depth>WET_EPS))continue;
    const col=i%grid.cols,row=Math.floor(i/grid.cols);
    const neighbors=[col>0?i-1:-1,col<grid.cols-1?i+1:-1,row>0?i-grid.cols:-1,row<grid.rows-1?i+grid.cols:-1];
    const dry=neighbors.map(k=>k>=0&&grid.cells[k]!==0&&depthAt(grid,sim,k)<=WET_EPS?1:0);
    const [x,z]=center(grid,i);
    // Only a sub-decimetre display offset to avoid coplanar z-fighting.
    const h=grid.elevation[i]+depth-DATUM+.025;
    for(let j=0;j<6;j++){
      const k=cell*6+j, [a,b]=corners[j];
      out.position.set([x+a*s,h,z+b*s],k*3);
      out.depth[k]=depth;
      out.local.set([(a+1)/2,(b+1)/2],k*2);
      out.edges.set(dry,k*4);
    }
    out.cells[cell++]=i;
  }
  out.count=cell*6;
  return out;
}
export function budget(w,h,dpr,preset){
  const cap=preset==='cinematic'?2500000:preset==='balanced'?1250000:600000;
  const max=preset==='cinematic'?2:preset==='balanced'?1.3:0.85;
  return Math.min(max, dpr||1,Math.sqrt(cap/Math.max(1,w*h)));
}
