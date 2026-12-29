attribute float relElev;
attribute float noDataEdge;
attribute float curvature;
attribute vec3 trueNormal;

varying vec3 vWorldPos;
varying vec3 vDisplayNormal;
varying vec3 vTrueNormal;
varying vec2 vGridUv;
varying float vRelElev;
varying float vNoDataEdge;
varying float vCurvature;

void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vWorldPos = world.xyz;
  vDisplayNormal = normalize(mat3(modelMatrix) * normal);
  vTrueNormal = normalize(trueNormal);
  vGridUv = uv;
  vRelElev = relElev;
  vNoDataEdge = noDataEdge;
  vCurvature = curvature;
  gl_Position = projectionMatrix * viewMatrix * world;
}
