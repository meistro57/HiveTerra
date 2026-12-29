attribute float cellDepth;
attribute vec2 cellUV;
attribute vec4 shoreEdges;
varying vec3 worldPos;
varying float depthM;
varying vec2 uvCell;
varying vec4 edges;
void main(){
  vec4 world=modelMatrix*vec4(position,1.0);
  worldPos=world.xyz;
  depthM=cellDepth;uvCell=cellUV;edges=shoreEdges;
  gl_Position=projectionMatrix*viewMatrix*world;
}
