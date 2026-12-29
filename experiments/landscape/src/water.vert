attribute float cellDepth;
attribute vec2 cellUV;
attribute vec4 shoreEdges;
attribute float cellSpeed;
attribute vec2 shoreDir;
attribute vec2 flowVec;
attribute float cellReservoir;

varying vec3 vWorldPos;
varying float vDepthM;
varying vec2 vCellUV;
varying vec4 vEdges;
varying float vSpeed;
varying vec2 vShoreDir;
varying vec2 vFlow;
varying float vReservoir;
varying vec4 vReflClip;

uniform mat4 uReflectionMatrix;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vDepthM = cellDepth;
  vCellUV = cellUV;
  vEdges = shoreEdges;
  vSpeed = cellSpeed;
  vShoreDir = shoreDir;
  vFlow = flowVec;
  vReservoir = cellReservoir;
  vReflClip = uReflectionMatrix * world;
  gl_Position = projectionMatrix * viewMatrix * world;
}
